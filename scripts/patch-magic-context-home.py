#!/usr/bin/env python3
"""Reapply the local MC home-project Dreamer fix after vendor updates.
Fails without writing if the upstream code no longer matches; review before adapting.
"""
from pathlib import Path

TARGET = Path(__file__).resolve().parents[1] / 'vendor/node_modules/@cortexkit/pi-magic-context/dist/index.js'
REPLACEMENTS = [
    ('  if (!isUsableProjectIdentity(opts.projectIdentity) || directory === parse(directory).root || directory === homedir2()) {',
     '  if (!isUsableProjectIdentity(opts.projectIdentity) || directory === parse(directory).root || (directory === homedir2() && opts.allowHomeProject !== true)) {'),
    ('      projectDir: current.projectDir,\n      projectIdentity: current.projectIdentity,\n      registrationOwner: dreamerRegistrationOwner,',
     '      projectDir: current.projectDir,\n      allowHomeProject: current.config.allow_home_project === true,\n      projectIdentity: current.projectIdentity,\n      registrationOwner: dreamerRegistrationOwner,'),
]


def patch(text):
    for old, new in REPLACEMENTS:
        if text.count(new) == 1 and old not in text:
            continue
        if text.count(old) != 1 or new in text:
            raise RuntimeError('Upstream changed: refusing to patch; inspect registerPiDreamerProject')
        text = text.replace(old, new, 1)
    return text


if __name__ == '__main__':
    original = TARGET.read_text()
    updated = patch(original)
    if original == updated:
        print('Home-project Dreamer patch already applied')
    else:
        TARGET.write_text(updated)
        print('Applied home-project Dreamer patch; restart Pi to load it')
