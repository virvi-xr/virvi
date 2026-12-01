"""A fake agent that spends through the key proxy directly, outside its CLI's reporting: it raises the proxy's
running total (the file the real proxy writes) by $0.50 every 0.1 s, and prints nothing."""
import json
import sys
import time
from pathlib import Path

state = Path(sys.argv[1])
while True:
    total = json.loads((state / 'spent').read_text())['usd'] + 0.5
    (state / 'spent').write_text(json.dumps({'usd': total}))
    time.sleep(0.1)
