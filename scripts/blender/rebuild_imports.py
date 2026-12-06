"""Rebuild credited replacements from cached source models, one Blender process at a time.

BLENDER=/path/to/blender python3 scripts/blender/rebuild_imports.py /path/to/downloads [ids...]
Source filenames and attribution are recorded in replacement-sources.json.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / 'scripts/blender'


def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    sources = Path(sys.argv[1]).resolve()
    registry = json.loads((SCRIPTS / 'replacement-sources.json').read_text())
    cars = {c['id']: c for c in json.loads((SCRIPTS / 'cars.json').read_text())}
    blender = os.environ.get('BLENDER', 'blender')
    for car_id in sys.argv[2:] or registry:
        entry = registry[car_id]
        src = sources / entry['sourceFile']
        if not src.is_file():
            raise FileNotFoundError(src)
        env = os.environ.copy()
        env.update(VEHICLE_ID=car_id, MAX_TRIS=str(entry.get('maxTris', 85000)), MAX_TEX='512', TEX_BUDGET='2097152',
                   LAMPS='manual' if entry['manualLamps'] else '')
        with tempfile.TemporaryDirectory(prefix='vehicle-import-') as temp:
            temp = Path(temp)

            def run(script, *args):
                subprocess.run([blender, '--disable-autoexec', '-b', '-t', '2', '--python-exit-code', '1', '--python',
                                str(SCRIPTS / script), '--', *map(str, args)],
                               cwd=ROOT, env=env, check=True)

            if entry['prepare']:
                prepared = temp / 'prepared.glb'
                run('prepare_import.py', src, prepared, car_id)
                src = prepared
            fitted = temp / 'fitted.glb'
            run('import_model.py', src, fitted, entry.get('length', cars[car_id]['dims'][0]), int(entry['flip']))
            final = temp / 'final.glb'
            run('finish_import.py', fitted, final, car_id)
            data = final.read_bytes()
            if len(data) > 2_621_440:
                raise ValueError(f'{car_id}: exceeds 2.5 MB')
            doc = json.loads(data[20:20 + int.from_bytes(data[12:16], 'little')])
            for kind in ['head', 'tail']:
                if not any(m.get('name', '').lower().startswith(kind) for m in doc['materials']):
                    raise ValueError(f'{car_id}: missing {kind} lamps')
            dest = ROOT / 'public/vehicles' / car_id / 'model.glb'
            pending = dest.with_suffix('.pending')
            pending.write_bytes(data)
            pending.replace(dest)
            print(f'Rebuilt {car_id}: {len(data):,} bytes', flush=True)


if __name__ == '__main__':
    main()
