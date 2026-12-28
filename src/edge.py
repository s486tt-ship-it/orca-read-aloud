"""One Edge process per reading. Write only to the worker's reserved file."""
import asyncio
import json
import os
import sys

import edge_tts


async def synthesize(voice, job):
    text = job['text']
    cursor = 0
    # A delayed interpreter (including one launched by py) must never
    # recreate a file after cancellation, or truncate a replacement.
    with open(job['path'], 'r+b') as audio:
        info = os.fstat(audio.fileno())
        if str(info.st_ino) != job['key'].split('-')[0] or info.st_nlink != 1 or info.st_size:
            raise IOError()
        async for chunk in voice.stream():
            if chunk['type'] == 'audio':
                audio.write(chunk['data'])
            elif chunk['type'] in ('SentenceBoundary', 'WordBoundary'):
                # Older edge-tts versions return words. Use the original UTF-16
                # indices shared by the worker and Windows, even after emoji.
                phrase = chunk['text'].strip()
                start = text.find(phrase, cursor)
                if phrase and start >= 0:
                    index = len(text[:start].encode('utf-16-le')) // 2
                    print('CUE', chunk['offset'] // 10000, index, flush=True)
                    cursor = start + len(phrase)


async def main():
    for line in sys.stdin.buffer:
        if line.strip() == b'PING':
            print('END 0', flush=True)
            continue
        try:
            job = json.loads(line)
            voice = edge_tts.Communicate(job['text'], job['voice'], rate=f"{job['rate']:+d}%")
            await asyncio.wait_for(synthesize(voice, job), timeout=15)
        except Exception:
            print('END 2', flush=True)
        else:
            print('END 0', flush=True)


asyncio.run(main())
