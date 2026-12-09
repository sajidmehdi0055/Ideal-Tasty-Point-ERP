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
WiFi-like / 4G-like network, as a mid-range phone stand-in; big lists; and two
saves (WRITES DATA; ONLY_SAVES=1 runs only those).
"""
import os, time
from playwright.sync_api import sync_playwright

API = os.environ.get('API_URL', 'http://127.0.0.1:3917')
UI = os.environ.get('UI_URL', 'http://127.0.0.1:4917')
USER, PASSWORD = os.environ['PERF_USER'], os.environ['PERF_PASSWORD']
# ONLY_SAVES=1: sign in and run section 4 only.
ONLY_SAVES = os.environ.get('ONLY_SAVES') == '1'

SCREENS = [
    '/items', '/catalog-settings', '/suppliers', '/purchases', '/purchase-orders', '/stock/locations',
    '/stock/ledger', '/receiving', '/transfers', '/stock/demands', '/stock/negative', '/stock/counts', '/admin/users',
    '/admin/permissions',
]


def forward(route):
    # The notification stream (P1a, text/event-stream) never ends: it would hold
    # "network idle" forever and is not part of a screen's data, so it is refused
    # here (the app falls back to its polling refresh).
    if '/api/notifications/stream' in route.request.url:
        route.abort()
        return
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

        if not ONLY_SAVES:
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
            # Batch 2 (A5-A7): one server page each.
            ('Stock Transfers', '/transfers', None, 'Stock transfers'),
            ('Goods Receiving', '/receiving', None, 'Goods receipts'),
            ('Kitchen demands -> All', '/stock/demands', 'All', 'Kitchen demands'),
        ]
        for label, path, tab, table in ([] if ONLY_SAVES else lists):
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

        # 4. Saves (ADR-0021 D-03 "a save showing on screen < 300 ms"): CPU 4x slower, WiFi.
        # WRITES DATA (one adjustment / one receive per run): disposable *_test database only.
        # Timed inside the page, from the click on Save (capture listener) until the
        # toast is in the DOM, the dialog is closed and the next frame is painted.
        # Playwright's own locator polling runs on the same throttled main thread and
        # would add ~150-250 ms, so the wait here polls every 250 ms only. The
        # transfers list is filtered to "In transit" first (an older build filters
        # it in the browser).
        # GETs are counted from the click until the network is idle (0 = no list read again).
        print()
        print('| Save (CPU 4x slower, WiFi) | Click -> on screen ms, each run (in the page) | GETs after the save |')
        print('|---|---|---:|')
        saves = {'Stock adjustment (Stock Ledger, Balances)': [], 'Receive transfer (Stock Transfers)': []}
        gets = {key: 0 for key in saves}

        def timed_save(submit_selector, done_text):
            page.evaluate("""([selector, text]) => {
              window.__save = {};
              let t0 = 0;
              document.querySelector(selector).addEventListener('click', () => { t0 = performance.now(); }, { capture: true, once: true });
              const observer = new MutationObserver(() => {
                if (!t0 || window.__save.ms) return;
                if (document.body.innerText.includes(text) && !document.querySelector('dialog[open]')) {
                  observer.disconnect();
                  // After the next frame is painted (rAF runs before style, layout and paint; the task after it, after them).
                  requestAnimationFrame(() => setTimeout(() => { window.__save.ms = performance.now() - t0; }, 0));
                }
              });
              observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
            }""", [submit_selector, done_text])
            calls = []
            listener = lambda request: calls.append(request.url) if request.method == 'GET' and '/api/' in request.url else None
            page.on('request', listener)
            page.evaluate('selector => document.querySelector(selector).click()', submit_selector)
            page.wait_for_function('window.__save.ms', polling=250, timeout=60000)
            page.wait_for_load_state('networkidle')
            page.remove_listener('request', listener)
            return page.evaluate('window.__save.ms'), len(calls)

        for run in range(int(os.environ.get('SAVE_RUNS', '5'))):
            page.goto(UI + '/stock/ledger')
            page.wait_for_function("document.querySelectorAll('table[aria-label=\"Stock balances\"] tbody tr').length > 0", timeout=60000)
            page.wait_for_load_state('networkidle')
            page.get_by_role('button', name='Adjust ').nth(run).click()
            dialog = page.get_by_role('dialog', name='Adjust stock')
            dialog.get_by_text('Increase', exact=True).click()
            dialog.get_by_label('Quantity', exact=False).fill('1')
            dialog.get_by_label('Reason (required)').fill(f'perf run {run}')
            ms, count = timed_save('button[type=submit][form=stock-adjust-form]', 'Adjustment saved')
            saves['Stock adjustment (Stock Ledger, Balances)'].append(ms)
            gets['Stock adjustment (Stock Ledger, Balances)'] += count

            page.goto(UI + '/transfers')
            page.wait_for_function("document.querySelectorAll('table[aria-label=\"Stock transfers\"] tbody tr').length > 0", timeout=60000)
            page.wait_for_load_state('networkidle')
            page.get_by_role('combobox', name='Status').select_option('SENT')
            receive = page.get_by_role('button', name='Receive TRF-').first
            receive.wait_for(timeout=60000)
            page.wait_for_load_state('networkidle')
            number = receive.get_attribute('aria-label').replace('Receive ', '')
            receive.click()
            dialog = page.get_by_role('dialog', name=f'Receive {number}')
            dialog.get_by_role('button', name='Receive transfer').wait_for(timeout=60000)
            ms, count = timed_save('dialog[open] button[type=submit]', f'{number} received')
            saves['Receive transfer (Stock Transfers)'].append(ms)
            gets['Receive transfer (Stock Transfers)'] += count
        for label, times in saves.items():
            print(f"| {label} | {', '.join(f'{value:.0f}' for value in times)} | {gets[label]} |")
        ctx.close()
        browser.close()


if __name__ == '__main__':
    run()
