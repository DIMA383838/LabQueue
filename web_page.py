"""Сборка HTTP-ответа со страницей, стилями и интерфейсом."""

from base64 import b64encode
from functools import lru_cache
from gzip import compress
from hashlib import sha256
from pathlib import Path


STATIC = Path(__file__).resolve().parent / 'static'
API_CSP = "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"


def signature(content):
    return b64encode(sha256(content).digest()).decode('ascii')


def inline_source(filename):
    return (STATIC / filename).read_bytes().replace(b'\r\n', b'\n').replace(b'\r', b'\n')


@lru_cache(maxsize=1)
def browser_bundle():
    script = inline_source('ui.bundle.js')
    revision = sha256(script).hexdigest()[:16]
    return f'/ui/{revision}.js', script, compress(script, compresslevel=7, mtime=0)


@lru_cache(maxsize=4)
def screen_page(mode):
    template = (STATIC / 'index.html').read_bytes()
    styles = inline_source('styles.css')
    bundle_path, script, _ = browser_bundle()
    logo = b'data:image/png;base64,' + b64encode((STATIC / 'logo.png').read_bytes())
    if mode in ('public', 'welcome'):
        script_tag = f'<script type="module" src="{bundle_path}"></script>'.encode('ascii')
        script_policy = "'self'"
    else:
        script_tag = b'<script type="module">' + script + b'</script>'
        script_policy = f"'sha256-{signature(script)}'"
    body_mode = 'public' if mode == 'welcome' else mode
    if mode == 'welcome':
        template = template.replace(b'<section id="home" hidden>', b'<section id="home">')
        template = template.replace(b'id="cabinet-link" href="/dashboard" hidden', b'id="cabinet-link" href="/dashboard"')
    content = (template.replace(b'data-mode="local"', f'data-mode="{body_mode}"'.encode('ascii'))
               .replace(b'/static/logo.png', logo)
               .replace(b'<link rel="stylesheet" href="/static/styles.css">', b'<style>' + styles + b'</style>')
               .replace(b'<script type="module" src="/static/app.js"></script>', script_tag))
    csp = (f"{API_CSP}; img-src 'self' data:; style-src 'sha256-{signature(styles)}'; "
           f"script-src {script_policy}")
    return content, compress(content, compresslevel=7, mtime=0), csp
