// SIMD kernels for Stockfih's NNUE (accumulator updates and the output layer), compiled to WebAssembly:
//   clang --target=wasm32 -O3 -msimd128 -nostdlib -Wl,--no-entry -Wl,--export-dynamic -Wl,--import-memory -o nnue.wasm nnue.c
// All pointers are byte offsets into the memory engine.js creates. H (accumulator width per perspective,
// including the 8 piece-square lanes of 'SFN2' nets) and HO (hidden width used by the output layer)
// must be multiples of 8.
#include <wasm_simd128.h>
typedef short i16;
static int H, HO;
__attribute__((visibility("default"))) void set_h(int h, int ho) { H = h; HO = ho; }
#define LD(p) wasm_v128_load(p)
#define ST(p, v) wasm_v128_store(p, v)
// dst = src + a - r, for both perspective halves (each H wide; a/r rows for White then Black).
__attribute__((visibility("default"))) void u11(i16 *d, const i16 *s, const i16 *aw, const i16 *ab, const i16 *rw, const i16 *rb) {
  for (int j = 0; j < H; j += 8) {
    ST(d + j, wasm_i16x8_sub(wasm_i16x8_add(LD(s + j), LD(aw + j)), LD(rw + j)));
    ST(d + H + j, wasm_i16x8_sub(wasm_i16x8_add(LD(s + H + j), LD(ab + j)), LD(rb + j)));
  }
}
// dst = src + a - r - r2 (captures)
__attribute__((visibility("default"))) void u12(i16 *d, const i16 *s, const i16 *aw, const i16 *ab, const i16 *rw, const i16 *rb, const i16 *rw2, const i16 *rb2) {
  for (int j = 0; j < H; j += 8) {
    ST(d + j, wasm_i16x8_sub(wasm_i16x8_sub(wasm_i16x8_add(LD(s + j), LD(aw + j)), LD(rw + j)), LD(rw2 + j)));
    ST(d + H + j, wasm_i16x8_sub(wasm_i16x8_sub(wasm_i16x8_add(LD(s + H + j), LD(ab + j)), LD(rb + j)), LD(rb2 + j)));
  }
}
__attribute__((visibility("default"))) void copy2(i16 *d, const i16 *s) { for (int j = 0; j < 2 * H; j += 8) ST(d + j, LD(s + j)); }
// d (both halves) += sign * rows
__attribute__((visibility("default"))) void addrow(i16 *d, const i16 *w, const i16 *b) {
  for (int j = 0; j < H; j += 8) { ST(d + j, wasm_i16x8_add(LD(d + j), LD(w + j))); ST(d + H + j, wasm_i16x8_add(LD(d + H + j), LD(b + j))); }
}
__attribute__((visibility("default"))) void subrow(i16 *d, const i16 *w, const i16 *b) {
  for (int j = 0; j < H; j += 8) { ST(d + j, wasm_i16x8_sub(LD(d + j), LD(w + j))); ST(d + H + j, wasm_i16x8_sub(LD(d + H + j), LD(b + j))); }
}
// sum_j screlu(us[j]) * w2[j] + sum_j screlu(them[j]) * w2[H + j], with screlu(x) = clamp(x, 0, 255)^2.
// (v * w) fits in int16 because |w| <= 127; dot(v*w, v) gives int32 pairs, widened to int64 per step.
static inline v128_t half(const i16 *a, const i16 *w, v128_t acc) {
  const v128_t zero = wasm_i16x8_splat(0), qa = wasm_i16x8_splat(255);
  for (int j = 0; j < HO; j += 8) {
    v128_t v = wasm_i16x8_min(wasm_i16x8_max(LD(a + j), zero), qa);
    v128_t p = wasm_i32x4_dot_i16x8(wasm_i16x8_mul(v, LD(w + j)), v);
    acc = wasm_i64x2_add(acc, wasm_i64x2_extend_low_i32x4(p));
    acc = wasm_i64x2_add(acc, wasm_i64x2_extend_high_i32x4(p));
  }
  return acc;
}
__attribute__((visibility("default"))) double out(const i16 *us, const i16 *them, const i16 *w2) {
  v128_t acc = wasm_i64x2_splat(0);
  acc = half(us, w2, acc);
  acc = half(them, w2 + HO, acc);
  return (double)(wasm_i64x2_extract_lane(acc, 0) + wasm_i64x2_extract_lane(acc, 1));
}
