"""One Edge process per reading. Only audio goes to the per-reading temp directory."""
import asyncio
import json
import sys

import edge_tts


async def main():
    for line in sys.stdin.buffer:
        if line.strip() == b'PING':
            print('END 0', flush=True)
            continue
        try:
            job = json.loads(line)
            voice = edge_tts.Communicate(job['text'], job['voice'], rate=f"{job['rate']:+d}%")
            await asyncio.wait_for(voice.save(job['path']), timeout=15)
        except Exception:
            print('END 2', flush=True)
        else:
            print('END 0', flush=True)


asyncio.run(main())
