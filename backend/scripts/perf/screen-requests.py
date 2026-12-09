"""Performance audit (ADR-0021 D-03): first screen time and API requests per screen.

Uses the Python Playwright that is installed on the agent workstation (not a
project dependency). Serves the production build with `vite preview` and
forwards every /api call (fetch + fulfill, so the network emulation
below applies to the static assets, not to the API calls) to a running API on a disposable *_test database.

    cd frontend && npm run build && npx vite preview --port 4917 --strictPort &
    API_URL=http://127.0.0.1:3917 UI_URL=http://127.0.0.1:4917 PERF_USER=... PERF_PASSWORD=... \
        python3 -I backend/scripts/perf/screen-requests.py

Prints, per screen: API requests on open (the start-up refresh excluded), bytes
received from the API, time until the network is idle. Then first-screen times
(login -> Item Master rows; reload with warm cache) with 4x CPU slowdown and
WiFi-like / 4G-like network, as a mid-range phone stand-in.
"""
import os, time
from playwright.sync_api import sync_playwright

API = os.environ.get('API_URL', 'http://127.0.0.1:3917')
UI = os.environ.get('UI_URL', 'http://127.0.0.1:4917')
USER, PASSWORD = os.environ['PERF_USER'], os.environ['PERF_PASSWORD']

SCREENS = [
    '/items', '/catalog-settings', '/suppliers', '/purchases', '/purchase-orders', '/stock/locations',
    '/stock/ledger', '/receiving', '/transfers', '/stock/negative', '/stock/counts', '/admin/users',
    '/admin/permissions',
]


def forward(route):
    # fetch + fulfill (not continue_ with a new URL), so the refresh cookie the
    # API sets is kept for the UI origin, as behind a same-origin proxy.
    response = route.fetch(url=route.request.url.replace(UI, API, 1))
    route.fulfill(response=response)


def sign_in(page):
    page.get_by_label('Username').fill(USER)
    page.get_by_label('Password', exact=True).fill(PASSWORD)
    page.keyboard.press('Enter')


def run():
    with sync_playwright() as p:
        browser = p.chromium.launch()

        # 1. Requests per screen (no throttling): open each screen by a full navigation.
        ctx = browser.new_context(viewport={'width': 1440, 'height': 900})
        page = ctx.new_page()
        page.route('**/api/**', forward)
        page.goto(UI + '/items')
        sign_in(page)
        page.wait_for_load_state('networkidle')
        print('| Screen (opened by URL) | API requests on open | Distinct endpoints | API bytes | Time to first network idle ms |')
        print('|---|---:|---|---:|---:|')
        for screen in SCREENS:
            responses = []

            def on_response(response, responses=responses):
                if '/api/' in response.url and '/api/auth/refresh' not in response.url:
                    responses.append(response)

            page.on('response', on_response)
            started = time.perf_counter()
            page.goto(UI + screen)
            page.wait_for_load_state('networkidle')
            elapsed = (time.perf_counter() - started) * 1000
            # Follow-up requests start only after a big list has rendered: wait, then idle again.
            page.wait_for_timeout(2500)
            page.wait_for_load_state('networkidle')
            page.remove_listener('response', on_response)
            calls = []
            for response in responses:
                try:
                    size = len(response.body())
                except Exception:
                    size = 0
                calls.append((response.request.method, response.url.split('/api/', 1)[1].split('?')[0], size))
            names = sorted({c[1] if c[1].count('/') < 3 else c[1].rsplit('/', 1)[0] + '/:id' for c in calls})
            print(f"| {screen} | {len(calls)} | {', '.join(names)} | {sum(c[2] for c in calls) // 1024} KB | {elapsed:.0f} |")
        ctx.close()

        # 2. First screen, phone stand-in: 4x CPU slowdown + network profile.
        profiles = {
            'restaurant WiFi (20 ms, 20 Mbit/s)': dict(latency=20, downloadThroughput=20e6 / 8, uploadThroughput=10e6 / 8),
            '4G outside (80 ms, 4 Mbit/s)': dict(latency=80, downloadThroughput=4e6 / 8, uploadThroughput=2e6 / 8),
        }
        print()
        print('| Network (CPU 4x slower) | Open URL -> login form, cold cache ms | Sign in -> Item Master rows ms | Reload -> rows, warm cache ms | Asset bytes on wire (cold) |')
        print('|---|---:|---:|---:|---:|')
        for label, net in profiles.items():
            ctx = browser.new_context(viewport={'width': 412, 'height': 915}, is_mobile=True, has_touch=True)
            page = ctx.new_page()
            cdp = ctx.new_cdp_session(page)
            cdp.send('Network.enable')
            cdp.send('Network.emulateNetworkConditions', dict(offline=False, **net))
            cdp.send('Emulation.setCPUThrottlingRate', {'rate': 4})
            page.route('**/api/**', forward)
            asset_bytes = []
            page.on('requestfinished', lambda r: asset_bytes.append(r.sizes()['responseBodySize']) if '/assets/' in r.url else None)
            started = time.perf_counter()
            page.goto(UI + '/items')
            page.get_by_label('Username').wait_for()
            to_login = (time.perf_counter() - started) * 1000
            started = time.perf_counter()
            sign_in(page)
            page.wait_for_function("document.querySelectorAll('tbody tr').length > 0", timeout=60000)
            cold = (time.perf_counter() - started) * 1000
            # Warm: reload (assets from cache, refresh cookie present), until rows show again.
            started = time.perf_counter()
            page.reload()
            page.wait_for_function("document.querySelectorAll('tbody tr').length > 0", timeout=60000)
            warm = (time.perf_counter() - started) * 1000
            print(f'| {label} | {to_login:.0f} | {cold:.0f} | {warm:.0f} | {sum(asset_bytes) // 1024} KB |')
            ctx.close()

        # 3. Big lists (ADR-0021 batch 1): CPU 4x slower, WiFi profile, from opening the
        # screen (signed in) until its first rows are in the DOM, and the rows shown.
        print()
        print('| Big list (CPU 4x slower, WiFi) | Open -> first rows ms | Rows in the DOM | API requests |')
        print('|---|---:|---:|---:|')
        ctx = browser.new_context(viewport={'width': 1440, 'height': 900})
        page = ctx.new_page()
        cdp = ctx.new_cdp_session(page)
        cdp.send('Network.enable')
        cdp.send('Network.emulateNetworkConditions', dict(offline=False, latency=20, downloadThroughput=20e6 / 8, uploadThroughput=10e6 / 8))
        cdp.send('Emulation.setCPUThrottlingRate', {'rate': 4})
        page.route('**/api/**', forward)
        page.goto(UI + '/items')
        sign_in(page)
        page.wait_for_function("document.querySelectorAll('tbody tr').length > 0", timeout=60000)
        lists = [
            ('Stock Ledger -> Movements tab', '/stock/ledger', "Movements", 'Stock movements'),
            ('Purchases & Rates', '/purchases', None, 'Purchase records'),
            ('Purchase Orders', '/purchase-orders', None, 'Purchase orders'),
            ('Catalog settings -> Pack variants', '/catalog-settings', 'Pack variants', 'Pack variants'),
        ]
        for label, path, tab, table in lists:
            page.goto(UI + path)
            page.wait_for_load_state('networkidle')
            calls = []
            listener = lambda response, calls=calls: calls.append(response.url) if '/api/' in response.url and '/api/auth/' not in response.url else None
            page.on('response', listener)
            started = time.perf_counter()
            if tab:
                page.get_by_role('tab', name=tab).click()
            else:
                page.reload()
            selector = f'table[aria-label="{table}"] tbody tr'
            page.wait_for_function(f"document.querySelectorAll('{selector}').length > 0", timeout=180000)
            elapsed = (time.perf_counter() - started) * 1000
            page.wait_for_load_state('networkidle')
            page.remove_listener('response', listener)
            rows = page.evaluate(f"document.querySelectorAll('{selector}').length")
            print(f'| {label} | {elapsed:.0f} | {rows} | {len(calls)} |')
        ctx.close()
        browser.close()


if __name__ == '__main__':
    run()
