"""Alpha-beta search (negamax + principal variation search).

Features: iterative deepening, aspiration windows, transposition table,
quiescence search, check extension, null-move pruning, reverse futility pruning,
late move reductions, killer + history move ordering, MVV-LVA capture ordering,
repetition / fifty-move draw detection, and time management.
"""
import time
import chess

from .evaluate import evaluate, MG_VALUE

INF = 1_000_000
MATE = 100_000
MATE_BOUND = MATE - 1000
TB_WIN = MATE_BOUND - 200  # Syzygy win without a known mate distance
MAX_PLY = 128

EXACT, LOWER, UPPER = 0, 1, 2

PIECE_VAL = [0, 100, 320, 330, 500, 900, 20000]


class SearchStopped(Exception):
    pass


class Limits:
    def __init__(self, depth=None, movetime=None, nodes=None, wtime=None, btime=None,
                 winc=0, binc=0, movestogo=None, infinite=False):
        self.depth = depth
        self.movetime = movetime
        self.nodes = nodes
        self.wtime = wtime
        self.btime = btime
        self.winc = winc or 0
        self.binc = binc or 0
        self.movestogo = movestogo
        self.infinite = infinite


class Searcher:
    def __init__(self, hash_entries=2_000_000, evaluator=None, tablebases=None):
        """evaluator: callable(board) -> centipawns for the side to move.
        Defaults to the handcrafted eval; swap in a neural net (NNUE / learned model) later."""
        self.evaluate = evaluator or evaluate
        self.tb = tablebases  # stockfih.tablebase.Tablebases or None
        self.tt = {}
        self.hash_entries = hash_entries
        self.stop_flag = False
        self.on_info = None  # callback(dict)
        self.reset_tables()

    def reset_tables(self):
        self.history = [[[0] * 64 for _ in range(64)] for _ in range(2)]
        self.killers = [[None, None] for _ in range(MAX_PLY + 1)]

    def new_game(self):
        self.tt.clear()
        self.reset_tables()

    def stop(self):
        self.stop_flag = True

    # ------------------------------------------------------------------ time
    def _allocate_time(self, board, lim):
        """Returns (soft_ms, hard_ms) or (None, None) for no time limit."""
        if lim.movetime is not None:
            t = max(1, lim.movetime - 20)
            return t, t
        left = lim.wtime if board.turn == chess.WHITE else lim.btime
        inc = lim.winc if board.turn == chess.WHITE else lim.binc
        if left is None:
            return None, None
        mtg = lim.movestogo if lim.movestogo else 30
        overhead = 30
        usable = max(1, left - overhead)
        soft = usable / mtg + inc * 0.75
        hard = min(usable * 0.4, soft * 4)
        soft = min(soft, hard)
        return max(1, soft), max(1, hard)

    def _check_time(self):
        if self.stop_flag:
            raise SearchStopped
        if self.hard_deadline is not None and time.perf_counter() >= self.hard_deadline:
            raise SearchStopped
        if self.node_limit is not None and self.nodes >= self.node_limit:
            raise SearchStopped

    # ------------------------------------------------------------- main loop
    def search(self, board: chess.Board, lim: Limits):
        """Run iterative deepening and return (best_move, score)."""
        board = board.copy(stack=True)  # a stop can unwind mid-move; never touch the caller's board
        self.stop_flag = False
        self.nodes = 0
        self.seldepth = 0
        self.start = time.perf_counter()
        soft, hard = (None, None) if lim.infinite else self._allocate_time(board, lim)
        self.soft_deadline = self.start + soft / 1000 if soft else None
        self.hard_deadline = self.start + hard / 1000 if hard else None
        self.node_limit = lim.nodes
        max_depth = lim.depth or MAX_PLY - 1

        if len(self.tt) > self.hash_entries:
            self.tt.clear()
        # Age history so old games do not dominate.
        for side in self.history:
            for row in side:
                for i in range(64):
                    row[i] >>= 3
        self.killers = [[None, None] for _ in range(MAX_PLY + 1)]

        # Keys of positions since the last irreversible move (for repetition detection).
        self.key_stack = []
        tmp = board.copy(stack=True)
        keys = [tmp._transposition_key()]
        while tmp.move_stack and len(keys) <= tmp.halfmove_clock:
            tmp.pop()
            keys.append(tmp._transposition_key())
        self.key_stack = list(reversed(keys))[:-1]  # current position is pushed in negamax

        legal = list(board.legal_moves)
        if not legal:
            return None, 0
        if self.tb:
            hit = self.tb.root_move(board, MATE, TB_WIN)
            if hit:
                if self.on_info:
                    self.on_info({"depth": 1, "seldepth": 1, "score": hit[1], "nodes": len(legal),
                                  "time": 0, "nps": 0, "pv": [hit[0]]})
                return hit
        best_move = legal[0]
        best_score = 0
        if len(legal) == 1 and not lim.infinite and lim.depth is None:
            max_depth = 1

        for depth in range(1, max_depth + 1):
            try:
                if depth >= 4:
                    window = 30
                    alpha, beta = best_score - window, best_score + window
                    while True:
                        score = self._root(board, depth, alpha, beta)
                        if score <= alpha:
                            alpha = max(-INF, alpha - window)
                            window *= 2
                        elif score >= beta:
                            beta = min(INF, beta + window)
                            window *= 2
                        else:
                            break
                        if window > 1000:
                            alpha, beta = -INF, INF
                else:
                    score = self._root(board, depth, -INF, INF)
            except SearchStopped:
                # Keep a partially searched iteration's move only if it was found and improved.
                if self.root_best is not None and self.root_best_score > -INF and depth > 1:
                    best_move = self.root_best
                break
            best_move, best_score = self.root_best, score
            self._report(board, depth, best_score)
            if abs(best_score) >= MATE_BOUND and not lim.infinite and lim.depth is None:
                if MATE - abs(best_score) <= depth:
                    break
            if self.soft_deadline is not None and time.perf_counter() > self.start + (self.soft_deadline - self.start) * 0.6:
                break
        return best_move, best_score

    def _report(self, board, depth, score):
        if self.on_info is None:
            return
        elapsed = time.perf_counter() - self.start
        self.on_info({
            "depth": depth,
            "seldepth": self.seldepth,
            "score": score,
            "nodes": self.nodes,
            "time": int(elapsed * 1000),
            "nps": int(self.nodes / elapsed) if elapsed > 0 else 0,
            "pv": self.extract_pv(board, depth),
        })

    def extract_pv(self, board, depth):
        pv = []
        b = board.copy(stack=False)
        seen = set()
        for _ in range(depth + 8):
            key = b._transposition_key()
            if key in seen:
                break
            seen.add(key)
            e = self.tt.get(key)
            if not e or e[3] is None:
                break
            m = e[3]
            if not b.is_legal(m):
                break
            pv.append(m)
            b.push(m)
        return pv

    # ------------------------------------------------------------ move order
    def _order(self, board, moves, tt_move, ply):
        killers = self.killers[ply]
        hist = self.history[board.turn]
        them = board.occupied_co[not board.turn]
        ep = board.ep_square
        scored = []
        for m in moves:
            if m == tt_move:
                s = 10_000_000
            else:
                to = m.to_square
                if (them >> to) & 1:
                    victim = board.piece_type_at(to)
                    attacker = board.piece_type_at(m.from_square)
                    s = 1_000_000 + PIECE_VAL[victim] * 10 - PIECE_VAL[attacker] // 10
                elif ep is not None and to == ep and board.pawns >> m.from_square & 1:
                    s = 1_000_000 + 1000 - 10
                elif m.promotion:
                    s = 950_000 + m.promotion
                elif m == killers[0]:
                    s = 900_000
                elif m == killers[1]:
                    s = 800_000
                else:
                    s = hist[m.from_square][m.to_square]
            scored.append((s, m))
        scored.sort(key=lambda x: x[0], reverse=True)
        return scored

    # ------------------------------------------------------------------ root
    def _root(self, board, depth, alpha, beta):
        self.root_best = None
        self.root_best_score = -INF
        key = board._transposition_key()
        e = self.tt.get(key)
        tt_move = e[3] if e else None
        self.key_stack.append(key)
        best_score = -INF
        orig_alpha = alpha
        try:
            ordered = self._order(board, list(board.legal_moves), tt_move, 0)
            for i, (_, m) in enumerate(ordered):
                board.push(m)
                try:
                    if i == 0:
                        score = -self._negamax(board, depth - 1, -beta, -alpha, 1, True)
                    else:
                        score = -self._negamax(board, depth - 1, -alpha - 1, -alpha, 1, True)
                        if alpha < score < beta:
                            score = -self._negamax(board, depth - 1, -beta, -alpha, 1, True)
                finally:
                    board.pop()
                if score > best_score:
                    best_score = score
                    self.root_best = m
                    self.root_best_score = score
                if score > alpha:
                    alpha = score
                if alpha >= beta:
                    break
        finally:
            self.key_stack.pop()
        flag = EXACT if orig_alpha < best_score < beta else (LOWER if best_score >= beta else UPPER)
        self.tt[key] = (depth, flag, best_score, self.root_best)
        return best_score

    # --------------------------------------------------------------- negamax
    def _is_repetition(self, key, halfmove):
        ks = self.key_stack
        n = len(ks)
        # Only positions with the same side to move, within the reversible window.
        lo = max(0, n - halfmove)
        i = n - 2
        while i >= lo:
            if ks[i] == key:
                return True
            i -= 2
        return False

    def _negamax(self, board, depth, alpha, beta, ply, can_null):
        self.nodes += 1
        if (self.nodes & 2047) == 0:
            self._check_time()
        if ply > self.seldepth:
            self.seldepth = ply

        key = board._transposition_key()
        if board.halfmove_clock >= 100 or self._is_repetition(key, board.halfmove_clock):
            return 0
        if ply >= MAX_PLY:
            return self.evaluate(board)
        if self.tb and chess.popcount(board.occupied) <= self.tb.max_pieces:
            tb_score = self.tb.score(board, ply, MATE, TB_WIN)
            if tb_score is not None:
                return tb_score

        # Mate distance pruning.
        alpha = max(alpha, -MATE + ply)
        beta = min(beta, MATE - ply - 1)
        if alpha >= beta:
            return alpha

        in_check = board.is_check()
        if in_check:
            depth += 1
        if depth <= 0:
            return self._qsearch(board, alpha, beta, ply)

        pv_node = beta - alpha > 1
        e = self.tt.get(key)
        tt_move = None
        if e is not None:
            e_depth, e_flag, e_score, tt_move = e
            if not pv_node and e_depth >= depth:
                if e_score >= MATE_BOUND:
                    e_score -= ply
                elif e_score <= -MATE_BOUND:
                    e_score += ply
                if e_flag == EXACT:
                    return e_score
                if e_flag == LOWER and e_score >= beta:
                    return e_score
                if e_flag == UPPER and e_score <= alpha:
                    return e_score

        static_eval = None
        if not in_check and not pv_node:
            static_eval = self.evaluate(board)
            # Reverse futility pruning.
            if depth <= 6 and static_eval - 90 * depth >= beta and abs(beta) < MATE_BOUND:
                return static_eval
            # Null-move pruning.
            if (can_null and depth >= 3 and static_eval >= beta
                    and board.occupied_co[board.turn] & ~(board.pawns | board.kings)):
                r = 3 + depth // 6
                self.key_stack.append(key)
                board.push(chess.Move.null())
                try:
                    score = -self._negamax(board, depth - 1 - r, -beta, -beta + 1, ply + 1, False)
                finally:
                    board.pop()
                    self.key_stack.pop()
                if score >= beta:
                    return beta if score >= MATE_BOUND else score

        # Internal iterative reduction: no TT move at a deep node, search shallower.
        if tt_move is None and depth >= 5:
            depth -= 1

        moves = list(board.legal_moves)
        if not moves:
            return -MATE + ply if in_check else 0

        futile = False
        if not in_check and not pv_node and depth <= 3:
            if static_eval is None:
                static_eval = self.evaluate(board)
            futile = static_eval + 100 + 120 * depth <= alpha

        ordered = self._order(board, moves, tt_move, ply)
        them = board.occupied_co[not board.turn]
        ep = board.ep_square
        orig_alpha = alpha
        best_score = -INF
        best_move = None
        self.key_stack.append(key)
        try:
            quiets_tried = []
            for i, (s, m) in enumerate(ordered):
                is_capture = ((them >> m.to_square) & 1) or (ep is not None and m.to_square == ep and board.pawns >> m.from_square & 1)
                quiet = not is_capture and not m.promotion

                board.push(m)
                gives_check = board.is_check()

                # Futility / late move pruning of quiet moves at shallow depth.
                if quiet and not gives_check and best_score > -MATE_BOUND and i > 0:
                    if futile or (not pv_node and depth <= 3 and i >= 4 + 4 * depth * depth):
                        board.pop()
                        continue

                new_depth = depth - 1
                if i == 0:
                    score = -self._negamax(board, new_depth, -beta, -alpha, ply + 1, True)
                else:
                    reduction = 0
                    if depth >= 3 and i >= 3 and quiet and not in_check and not gives_check:
                        reduction = 1 + (i >= 8) + (depth >= 8)
                        if pv_node:
                            reduction -= 1
                        if s >= 800_000:  # killer move
                            reduction = max(0, reduction - 1)
                        reduction = min(reduction, new_depth - 1)
                    score = -self._negamax(board, new_depth - reduction, -alpha - 1, -alpha, ply + 1, True)
                    if reduction and score > alpha:
                        score = -self._negamax(board, new_depth, -alpha - 1, -alpha, ply + 1, True)
                    if alpha < score < beta:
                        score = -self._negamax(board, new_depth, -beta, -alpha, ply + 1, True)
                board.pop()

                if score > best_score:
                    best_score = score
                    best_move = m
                    if score > alpha:
                        alpha = score
                        if score >= beta:
                            if quiet:
                                k = self.killers[ply]
                                if k[0] != m:
                                    k[1] = k[0]
                                    k[0] = m
                                h = self.history[board.turn]
                                bonus = depth * depth
                                h[m.from_square][m.to_square] += bonus
                                for q in quiets_tried:
                                    h[q.from_square][q.to_square] -= bonus
                            break
                if quiet:
                    quiets_tried.append(m)
        finally:
            self.key_stack.pop()

        if best_move is None:
            # Every move was pruned; fall back to a fail-low bound.
            return alpha

        flag = EXACT if orig_alpha < best_score < beta else (LOWER if best_score >= beta else UPPER)
        store = best_score
        if store >= MATE_BOUND:
            store += ply
        elif store <= -MATE_BOUND:
            store -= ply
        self.tt[key] = (depth, flag, store, best_move)
        return best_score

    # ------------------------------------------------------------ quiescence
    def _qsearch(self, board, alpha, beta, ply):
        self.nodes += 1
        if (self.nodes & 2047) == 0:
            self._check_time()
        if ply > self.seldepth:
            self.seldepth = ply
        if ply >= MAX_PLY:
            return self.evaluate(board)

        in_check = board.is_check()
        if in_check:
            moves = list(board.legal_moves)
            if not moves:
                return -MATE + ply
            best = -INF
            for _, m in self._order(board, moves, None, min(ply, MAX_PLY)):
                board.push(m)
                score = -self._qsearch(board, -beta, -alpha, ply + 1)
                board.pop()
                if score > best:
                    best = score
                    if score > alpha:
                        alpha = score
                        if score >= beta:
                            break
            return best

        stand_pat = self.evaluate(board)
        if stand_pat >= beta:
            return stand_pat
        if stand_pat > alpha:
            alpha = stand_pat

        scored = []
        for m in board.generate_legal_captures():
            victim = board.piece_type_at(m.to_square) or chess.PAWN  # en passant
            gain = PIECE_VAL[victim] + (PIECE_VAL[m.promotion] - 100 if m.promotion else 0)
            # Delta pruning.
            if stand_pat + gain + 200 < alpha:
                continue
            attacker = board.piece_type_at(m.from_square)
            # Skip obviously losing captures of defended pieces (cheap SEE approximation).
            if PIECE_VAL[attacker] > PIECE_VAL[victim] + 50 and board.is_attacked_by(not board.turn, m.to_square):
                continue
            scored.append((gain * 10 - PIECE_VAL[attacker] // 10, m))
        scored.sort(key=lambda x: x[0], reverse=True)

        best = stand_pat
        for _, m in scored:
            board.push(m)
            score = -self._qsearch(board, -beta, -alpha, ply + 1)
            board.pop()
            if score > best:
                best = score
                if score > alpha:
                    alpha = score
                    if score >= beta:
                        break
        return best
