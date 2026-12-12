"""Rebuild credited replacements from cached source models, one Blender process at a time.

BLENDER=/path/to/blender python3 -I scripts/blender/rebuild_imports.py /path/to/downloads [ids...]
Source filenames and attribution are recorded in replacement-sources.json.
MAX_TRIS, MAX_TEX and TEX_BUDGET override the triangle target, texture edge and total texture pixels.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / 'scripts/blender'
MAX_MODEL_BYTES = 4_194_304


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
        vehicle = ROOT / 'public/vehicles' / car_id
        is_bike = json.loads((vehicle / 'config.json').read_text()).get('type') == 'bike'
        default_tris = entry.get('maxTris', 120_000 if is_bike else 200_000)
        env = os.environ.copy()
        env.pop('SF_DL', None)
        env.update(VEHICLE_ID=car_id, BIKE=str(int(is_bike)),
                   MAX_TRIS=os.environ.get('MAX_TRIS', str(default_tris)),
                   MAX_TEX=os.environ.get('MAX_TEX', '1024'),
                   TEX_BUDGET=os.environ.get('TEX_BUDGET', str(8 * 1024 * 1024)),
                   LAMPS='manual' if entry['manualLamps'] else '')
        with tempfile.TemporaryDirectory(prefix='vehicle-import-') as temp:
            temp = Path(temp)

            def run(script, *args):
                subprocess.run([blender, '--background', '--disable-autoexec', '-t', '2', '--python-exit-code', '1', '--python',
                                str(SCRIPTS / script), '--', *map(str, args)],
                               cwd=ROOT, env=env, check=True)

            if entry['prepare']:
                prepared = temp / 'prepared.glb'
                run('prepare_import.py', src, prepared, car_id)
                src = prepared
            fitted = temp / 'fitted.glb'
            length = entry.get('length')
            if length is None:
                length = cars[car_id]['dims'][0]
            run('import_model.py', src, fitted, length, int(entry['flip']))
            final = temp / 'final.glb'
            run('finish_import.py', fitted, final, car_id)
            if entry.get('fix'):
                fixed = temp / 'fixed.glb'
                run('fix_model.py', final, fixed, car_id)
                final = fixed
            if entry.get('refine'):
                refined = temp / 'refined.glb'
                run('refine_existing.py', final, refined)
                final = refined
            data = final.read_bytes()
            if len(data) >= MAX_MODEL_BYTES:
                raise ValueError(f'{car_id}: {len(data):,} bytes must be under {MAX_MODEL_BYTES:,}')
            doc = json.loads(data[20:20 + int.from_bytes(data[12:16], 'little')])
            for kind in ['head', 'tail']:
                if kind == 'head' and entry.get('noHeadLamps'):
                    continue
                if not any(m.get('name', '').lower().startswith(kind) for m in doc['materials']):
                    raise ValueError(f'{car_id}: missing {kind} lamps')
            dest = vehicle / 'model.glb'
            pending = dest.with_suffix('.pending')
            pending.write_bytes(data)
            pending.replace(dest)
            print(f'Rebuilt {car_id}: {len(data):,} bytes', flush=True)


if __name__ == '__main__':
    main()
