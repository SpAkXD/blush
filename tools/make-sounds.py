"""Synthesises the alerts mod's sound packs into mods/alerts/sounds/<pack>/<event>.wav.

Run: python tools/make-sounds.py   (standard library only)
Three packs (chime, retro, calm), three events each: done, needs (waiting for you), focus (timer over).
"""
import math
import os
import struct
import wave

RATE = 22050
ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'mods', 'alerts', 'sounds')

NOTE = {'C5': 523.25, 'D5': 587.33, 'E5': 659.25, 'G5': 783.99, 'A5': 880.0, 'C6': 1046.5, 'E6': 1318.5,
        'G4': 392.0, 'A4': 440.0, 'C4': 261.63, 'E4': 329.63, 'F4': 349.23, 'B4': 493.88}


def tone(freq, dur, kind='sine', attack=0.01, release=0.25, gain=0.5):
    out = []
    n = int(RATE * dur)
    for i in range(n):
        t = i / RATE
        if kind == 'sine':
            v = math.sin(2 * math.pi * freq * t) + 0.3 * math.sin(4 * math.pi * freq * t) * math.exp(-t * 6)
        elif kind == 'square':
            v = 0.6 if math.sin(2 * math.pi * freq * t) >= 0 else -0.6
        else:  # soft: sine with a slow swell
            v = math.sin(2 * math.pi * freq * t) * (0.6 + 0.4 * math.sin(math.pi * min(1, t / dur)))
        env = min(1, t / attack) * (math.exp(-max(0, t - attack) / release))
        out.append(v * env * gain)
    return out


def seq(parts, gap=0.0):
    out = []
    for p in parts:
        out.extend(p)
        out.extend([0.0] * int(RATE * gap))
    return out


def save(path, samples):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    peak = max(1e-6, max(abs(s) for s in samples))
    scale = 0.8 / peak if peak > 0.8 else 1
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(b''.join(struct.pack('<h', int(max(-1, min(1, s * scale)) * 32767)) for s in samples))


PACKS = {
    'chime': {
        'done': seq([tone(NOTE['E5'], 0.18), tone(NOTE['G5'], 0.18), tone(NOTE['C6'], 0.5)], 0.02),
        'needs': seq([tone(NOTE['C6'], 0.16), tone(NOTE['G5'], 0.16), tone(NOTE['C6'], 0.16), tone(NOTE['G5'], 0.4)], 0.05),
        'focus': seq([tone(NOTE['C5'], 0.3, release=0.4), tone(NOTE['E5'], 0.3, release=0.4), tone(NOTE['G5'], 0.3, release=0.4), tone(NOTE['C6'], 0.8, release=0.6)], 0.03),
    },
    'retro': {
        'done': seq([tone(NOTE['C5'], 0.08, 'square', 0.002, 0.08, 0.3), tone(NOTE['E5'], 0.08, 'square', 0.002, 0.08, 0.3), tone(NOTE['G5'], 0.08, 'square', 0.002, 0.08, 0.3), tone(NOTE['C6'], 0.2, 'square', 0.002, 0.15, 0.3)]),
        'needs': seq([tone(NOTE['A5'], 0.1, 'square', 0.002, 0.08, 0.3), tone(NOTE['A4'], 0.1, 'square', 0.002, 0.08, 0.3)] * 2, 0.04),
        'focus': seq([tone(NOTE['G4'], 0.12, 'square', 0.002, 0.1, 0.3), tone(NOTE['C5'], 0.12, 'square', 0.002, 0.1, 0.3), tone(NOTE['E5'], 0.12, 'square', 0.002, 0.1, 0.3), tone(NOTE['G5'], 0.12, 'square', 0.002, 0.1, 0.3), tone(NOTE['C6'], 0.35, 'square', 0.002, 0.25, 0.3)]),
    },
    'calm': {
        'done': seq([tone(NOTE['G4'], 0.6, 'soft', 0.05, 0.5, 0.4), tone(NOTE['C5'], 0.9, 'soft', 0.05, 0.7, 0.4)], 0.0),
        'needs': seq([tone(NOTE['E5'], 0.5, 'soft', 0.04, 0.45, 0.4), tone(NOTE['C5'], 0.7, 'soft', 0.04, 0.6, 0.4)]),
        'focus': seq([tone(NOTE['C4'], 0.8, 'soft', 0.1, 0.7, 0.4), tone(NOTE['G4'], 0.8, 'soft', 0.1, 0.7, 0.4), tone(NOTE['C5'], 1.4, 'soft', 0.1, 1.0, 0.4)]),
    },
}

if __name__ == '__main__':
    for pack, events in PACKS.items():
        for event, samples in events.items():
            save(os.path.join(ROOT, pack, event + '.wav'), samples)
    print('sounds written to', ROOT)
