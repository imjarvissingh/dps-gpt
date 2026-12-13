"""Destructive to synthetic fixtures only. Run against a disposable Notice Desk."""
import os
import uuid

from playwright.sync_api import expect, sync_playwright

base = os.environ['DPS_DESK_TEST_URL']
email = os.environ['DPS_DESK_TEST_EDITOR_EMAIL']
password = os.environ['DPS_DESK_TEST_EDITOR_PASSWORD']
prefix = 'Synthetic retry ' + uuid.uuid4().hex[:8]

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.environ.get('DPS_CHROMIUM_PATH'))
    context = browser.new_context()
    page = context.new_page()

    def sign_in(tab):
        tab.get_by_label('Staging email').fill(email)
        tab.get_by_label('Password').fill(password)
        tab.get_by_role('button', name='Sign in').click()
        expect(tab.get_by_text('Signed in as editor.')).to_be_visible()

    def submit(tab, title):
        tab.get_by_label('Title', exact=True).fill(title)
        tab.get_by_label('Details').fill('Synthetic fixture')
        tab.get_by_label('Effective start (IST)').fill('2070-03-01')
        tab.get_by_label('Effective end (IST)').fill('2070-03-01')
        tab.get_by_role('button', name='Save for review').click()

    def intercept(tab, title, hold=False):
        captured = []

        def handler(route):
            request = route.request
            data = request.post_data_json if request.method == 'POST' else {}
            if data.get('title') != title:
                route.continue_()
                return
            response = route.fetch(max_retries=0)
            captured.append((data['requestKey'], response.status, response.json()))
            if hold and len(captured) == 1:
                captured.append((route, response))
            elif len(captured) == 1 and not hold:
                route.abort('connectionreset')
            else:
                route.fulfill(response=response)

        tab.route('**/api/desk', handler)
        return captured, handler

    page.goto(base)
    sign_in(page)
    title = prefix + ' lost response'
    responses, handler = intercept(page, title)
    submit(page, title)
    expect(page.locator('#feedback')).to_have_attribute('data-error', 'true')
    page.get_by_role('button', name='Save for review').click()
    expect(page.locator('#feedback')).to_have_text('Draft saved for review.')
    assert len(responses) == 2
    first, retry = responses
    assert first[0] == retry[0] and first[1] == retry[1] == 200
    assert first[2]['id'] == retry[2]['id'] and retry[2]['replayed'] is True
    expect(page.locator('#drafts').get_by_role('heading', name=title, exact=True)).to_have_count(1)
    page.unroute('**/api/desk', handler)
    print('PASS: committed response lost, same key and notice on retry')

    title = prefix + ' prior session'
    responses, handler = intercept(page, title)
    submit(page, title)
    expect(page.locator('#feedback')).to_have_attribute('data-error', 'true')
    assert responses[0][1] == 200
    page.unroute('**/api/desk', handler)
    page.get_by_role('button', name='Sign out').click()
    expect(page.get_by_role('button', name='Sign in')).to_be_visible()
    sign_in(page)
    submit(page, prefix + ' new session')
    expect(page.locator('#feedback')).to_have_text('Draft saved for review.')
    print('PASS: same-account sign-out and sign-in starts a fresh form')

    title = prefix + ' slow save'
    responses, handler = intercept(page, title, hold=True)
    submit(page, title)
    expect(page.get_by_role('button', name='Save for review')).to_be_disabled()
    page.get_by_role('button', name='Reset form').click()
    next_title = prefix + ' next form'
    page.get_by_label('Title', exact=True).fill(next_title)
    pending, response = responses[1]
    pending.fulfill(response=response)
    expect(page.get_by_role('button', name='Save for review')).to_be_enabled()
    expect(page.get_by_label('Title', exact=True)).to_have_value(next_title)
    page.unroute('**/api/desk', handler)
    print('PASS: delayed save does not clear a newer form')

    second_tab = context.new_page()
    second_tab.goto(base)
    expect(second_tab.get_by_text('Signed in as editor.')).to_be_visible()
    payloads = []
    for tab, label in [(page, ' tab one'), (second_tab, ' tab two')]:
        with tab.expect_request(lambda req: req.method == 'POST' and req.url.endswith('/api/desk')) as request:
            submit(tab, prefix + label)
        payloads.append(request.value.post_data_json)
        expect(tab.locator('#feedback')).to_have_text('Draft saved for review.')
    assert payloads[0]['requestKey'] != payloads[1]['requestKey']
    print('PASS: independent tabs submit distinct request keys')
    browser.close()
