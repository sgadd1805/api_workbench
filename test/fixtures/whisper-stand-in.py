#!/usr/bin/env python3
# Stands in for Whisper in tests: takes the options of whisper.cpp's whisper-cli or of the Python command, and "hears" how loud each
# second of the WAV is. "-" and "pipe:" are stdin. Also makes something up in silence, as the real one does.
import array, io, json, math, os, sys, time, wave

args, opts, files = sys.argv[1:], {}, []
if args[:2] == ['-m', 'whisper']: args = args[2:]
while args:
    a = args.pop(0)
    if a in ('-oj', '-np'): opts[a] = True
    elif a.startswith('-') and a != '-': opts[a] = args.pop(0)
    else: files.append(a)
cpp = '-f' in opts
wav = opts['-f'] if cpp else files[0]
if os.environ.get('STAND_IN_FAIL'): sys.exit('error: failed to load the model')
with wave.open(io.BytesIO(sys.stdin.buffer.read()) if wav in ('-', 'pipe:') else wav) as w:
    assert (w.getframerate(), w.getnchannels(), w.getsampwidth()) == (16000, 1, 2)
    sound = array.array('h', w.readframes(w.getnframes()))
    assert len(sound) == w.getnframes(), 'the header does not match'
if os.environ.get('STAND_IN_COPY'): open(os.environ['STAND_IN_COPY'], 'ab').write(sound.tobytes())
if cpp and wav == '-' and '-of' not in opts: sys.exit() # as whisper-cli does
found = []
for s in range(0, max(1, len(sound) // 16000)):
    part = sound[s * 16000:(s + 1) * 16000]
    crossings = sum(1 for a, b in zip(part, part[1:]) if a < 0 <= b)
    loud = math.sqrt(sum(x * x for x in part) / max(1, len(part))) > 100
    found.append((s, s + 1, f' {round(crossings, -1)} *Hz*' if loud else ' Thank you.'))
    print(f'[00:00:{s:02d}.000 --> 00:00:{s + 1:02d}.000]  {found[-1][2]}', flush=True)
    time.sleep(float(os.environ.get('STAND_IN_SLOW', 0)))
if cpp and '-oj' not in opts: sys.exit()
if cpp:
    out, data = opts['-of'] + '.json', {'transcription': [{'offsets': {'from': a * 1000, 'to': b * 1000}, 'text': t} for a, b, t in found], 'language': opts['-l']}
else:
    out, data = os.path.join(opts['--output_dir'], os.path.splitext(os.path.basename(wav))[0] + '.json'), {'segments': [{'start': a, 'end': b, 'text': t} for a, b, t in found]}
json.dump(data, open(out, 'w'))
