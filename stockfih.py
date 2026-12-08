#!/usr/bin/env python3
"""Entry point: run `python stockfih.py` and point your chess GUI at it as a UCI engine."""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from stockfih.uci import main

if __name__ == "__main__":
    main()
