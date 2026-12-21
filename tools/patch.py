"""CRLF-safe text patcher for this repo.

dashboard.html / dashboard.css / app-main.js / nexa-videos.* are CRLF. Editing
them with tools that write LF makes the whole file show as changed in git diff,
so every patch goes through here: read, normalise to LF, replace, write back
with the file's ORIGINAL line ending.

Usage:
    from patch import patch_file
    patch_file('nexa-videos.js', old, new)          # exactly one match
    patch_file('nexa-videos.js', old, new, count=0) # all matches
"""
import io


def _read(path):
    with io.open(path, 'rb') as f:
        raw = f.read()
    crlf = raw.count(b'\r\n')
    return raw.decode('utf-8').replace('\r\n', '\n'), crlf > 0


def patch_file(path, old, new, count=1):
    text, is_crlf = _read(path)
    found = text.count(old)
    if count == 1 and found != 1:
        raise SystemExit(
            'patch_file(%r): expected 1 match, found %d\n--- old ---\n%s'
            % (path, found, old[:400])
        )
    if count == 0 and found == 0:
        raise SystemExit('patch_file(%r): no matches for\n%s' % (path, old[:400]))
    text = text.replace(old, new, count if count else -1)
    if is_crlf:
        text = text.replace('\n', '\r\n')
    with io.open(path, 'wb') as f:
        f.write(text.encode('utf-8'))
    print('patched %s (%d replacement%s, %s)'
          % (path, found, '' if found == 1 else 's', 'CRLF' if is_crlf else 'LF'))
