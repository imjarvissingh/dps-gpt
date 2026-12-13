"""Read-only browser smoke against a staging instance with the sample seed."""
import os
from playwright.sync_api import expect, sync_playwright

base = os.environ['DPS_DESK_TEST_URL']
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get('DPS_CHROMIUM_PATH'),
                                args=['--no-sandbox'])
    page = browser.new_page(viewport={'width': 390, 'height': 844}, is_mobile=True,
                            has_touch=True, device_scale_factor=2)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(base, wait_until='networkidle')
    expect(page.get_by_role('heading', name='Notice & Calendar Desk')).to_be_visible()
    expect(page.get_by_role('heading', name='Sample only: School opens at 9:30 a.m.')).to_be_visible()
    expect(page.get_by_text('Sample only: Staff briefing')).to_have_count(0)
    expect(page.get_by_role('heading', name='Draft a notice')).not_to_be_visible()
    assert page.evaluate('document.documentElement.scrollWidth') == 390
    page.get_by_role('textbox', name='Question').fill('What time does school open tomorrow?')
    page.get_by_role('button', name='Ask', exact=True).click()
    expect(page.locator('#answer')).to_contain_text('School opens at 9:30 a.m.')
    page.locator('#answer').get_by_role('link', name='Sample only: School opens at 9:30 a.m.').click()
    assert '#notice-' in page.url
    page.get_by_role('textbox', name='Question').fill('Is school closed tomorrow?')
    page.get_by_role('button', name='Ask', exact=True).click()
    expect(page.locator('#answer')).to_contain_text('don’t have a confirmed notice')
    expect(page.locator('#answer').get_by_role('link', name='Sample School school office')).to_be_visible()
    assert not errors, errors
    browser.close()
    print('PASS: 390px mobile Chromium, public response, no staff data, citation, and uncertainty fallback')
