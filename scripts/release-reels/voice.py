# voice.py words.json outdir model-folder : speaks {id: text} into outdir/id.wav and prints {id: seconds}
import json
import os
import sys

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro

words, out, models = json.load(open(sys.argv[1], encoding="utf-8")), sys.argv[2], sys.argv[3]
kokoro = Kokoro(os.path.join(models, "kokoro-v1.0.onnx"), os.path.join(models, "voices-v1.0.bin"))
seconds = {}
for name, text in words.items():
    sound, rate = kokoro.create(text, voice=os.environ.get("REEL_VOICE", "af_heart"), speed=1.0, lang="en-us")
    loud = np.nonzero(np.abs(sound) > 0.01)[0]  # cut the silence before and after
    sound = sound[max(0, loud[0] - 600) : loud[-1] + 2400]
    sf.write(os.path.join(out, f"{name}.wav"), sound, rate)
    seconds[name] = round(len(sound) / rate, 3)
print(json.dumps(seconds))
