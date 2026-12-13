(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const editor = $('draft'), login = $('login'), ask = $('ask');
  let role = 'public', editId = null, editRevision = null, answerEpoch = 0;
  let refreshEpoch = 0;
  let requestKey = null, draftEpoch = 0;
  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    return element;
  }
  function status(text, error = false) {
    $('feedback').textContent = text;
    $('feedback').dataset.error = String(error);
  }
  async function api(payload, query = '') {
    const response = await fetch('/api/desk' + query, {
      credentials:'same-origin', cache:'no-store',
      ...(payload && {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(typeof result.error === 'string' ? result.error : 'Staging service is unavailable. Try again.');
      error.status = response.status;
      throw error;
    }
    return result;
  }
  function safeSource(text, value) {
    if (!value) return node('span', text);
    try {
      const url = new URL(value,location.origin);
      if (!['https:','http:'].includes(url.protocol) || url.username || url.password) throw new Error();
      const link = node('a',text); link.href = url.href;
      const targetId = url.origin === location.origin && url.pathname === '/' && url.searchParams.get('notice');
      if (targetId && !url.searchParams.has('revision') && /^[a-z0-9-]+$/i.test(targetId)) link.href = '/#notice-' + targetId;
      return link;
    } catch { return node('span',text); }
  }
  function button(text, fn, primary = false) {
    const control = node('button',text,primary ? '' : 'secondary');
    control.type = 'button';
    control.addEventListener('click', () => attempt(control,fn));
    return control;
  }
  async function attempt(control, fn) {
    control.disabled = true;
    try { await fn(); } catch (error) { status(error.message, true); }
    finally { control.disabled = false; }
  }
  const editable = () => role === 'editor' || role === 'publisher';
  function resetDraft() {
    draftEpoch++;
    editId = null;
    editRevision = null;
    requestKey = null;
    editor.reset();
  }
  function edit(item, correct = false) {
    resetDraft();
    editId = item?.id ?? null;
    editRevision = item?.revision ?? null;
    if (item) for (const key of ['title','body','category','audience','start','end','sourceUrl']) {
      if (typeof item[key] === 'string') editor.elements[key].value = item[key];
    }
    $('editor-heading').textContent = correct ? 'Draft a correction' : item ? 'Edit draft' : 'Draft a notice';
    $('editing').textContent = correct ? 'The published version stays visible until a publisher approves this correction.' : 'Editors can save drafts. A publisher must review before publication.';
    editor.elements.title.focus();
  }
  async function transition(action, item) {
    const label = action === 'publish' ? 'Publish this sample notice?' : 'Retire this sample notice?';
    if (!window.confirm(label + '\n' + item.title)) return;
    await api({action,id:item.id,revision:item.revision});
    await refresh();
    status(action === 'publish' ? 'Sample notice published.' : 'Sample notice retired.');
  }
  function renderList(container, items, draft = false) {
    container.replaceChildren();
    if (!items?.length) container.append(node('p',draft ? 'No drafts awaiting review.' : 'No published notices to show.'));
    for (const item of items || []) {
      const section = node('article',null,'notice');
      if (!draft) section.id = 'notice-' + item.id;
      section.append(node('h3',item.title));
      for (const value of [draft ? 'Draft' : 'Published',item.category,item.audience === 'staff' ? 'Staff audience' : 'Public audience']) {
        section.append(node('span',value,'badge'));
      }
      section.append(node('p',item.start + ' to ' + item.end + ' (IST)', 'date'),node('p',item.body,'notice-body'));
      if (item.sourceUrl) {
        const source = node('p'); source.append(safeSource('Open official source',item.sourceUrl)); section.append(source);
      }
      if (editable()) {
        const controls = node('div',null,'actions');
        controls.append(button(draft ? 'Edit draft' : 'Draft correction',() => edit(item,!draft)));
        if (role === 'publisher') controls.append(button(draft ? 'Publish' : 'Retire',() => transition(draft ? 'publish' : 'retire',item),draft));
        section.append(controls);
      }
      container.append(section);
    }
  }
  async function refresh() {
    const epoch = ++refreshEpoch;
    const result = await api().catch(error => {
      if (epoch !== refreshEpoch || error.status !== 401) throw error;
      answerEpoch++;
      $('answer').replaceChildren();
      return api();
    });
    if (epoch !== refreshEpoch) return;
    const previousRole = role;
    role = ['viewer','editor','publisher'].includes(result.role) ? result.role : 'public';
    if (previousRole !== 'public' && role === 'public') {
      answerEpoch++;
      $('answer').replaceChildren();
    }
    const signedIn = role !== 'public';
    $('session').textContent = signedIn ? 'Signed in as ' + role + '.' : 'Preview access. Sign in with an authorized staging account to manage notices.';
    login.hidden = signedIn;
    $('logout').hidden = !signedIn;
    $('editor').hidden = !editable();
    $('review').hidden = !editable();
    $('family-mode').hidden = !signedIn;
    $('history-panel').hidden = !editable() || !result.history?.length;
    const history = $('history');
    history.replaceChildren();
    if (editable()) for (const entry of (result.history || []).slice(0,20)) {
      history.append(node('li',entry.action + ' · ' + entry.title + ' · revision ' + entry.revision + (entry.at ? ' · ' + entry.at : '')));
    }
    renderList($('drafts'),editable() ? result.drafts : [],true);
    const notices = result.notices || [];
    renderList($('notices'),notices);
    if (!editable()) { resetDraft(); ask.elements.family.checked = true; }

    const params = new URLSearchParams(location.search);
    const notice = params.get('notice'), revision = params.get('revision');
    if (notice && revision && !notices.some(item => item.id === notice && String(item.revision) === revision)) {
      const query = new URLSearchParams({notice,revision});
      try {
        const cited = (await api(undefined,'?'+query)).notices?.[0];
        if (epoch !== refreshEpoch) return;
        if (cited) renderList($('notices'),[cited,...notices]);
        else status('This cited revision is no longer available.',true);
      } catch (error) {
        if (epoch === refreshEpoch) status(error.message,true);
      }
    }
  }
  function submit(form, handler) {
    form.addEventListener('submit', e => {
      e.preventDefault();
      attempt(form.querySelector('button:not([type]),button[type=submit]'), () => handler(Object.fromEntries(new FormData(form))));
    });
  }
  submit(login, async data => {
    try { await api({action:'login',...data}); await refresh(); status('Signed in.'); }
    finally { login.elements.password.value = ''; }
  });
  $('logout').addEventListener('click', e => attempt(e.currentTarget,async () => {
    answerEpoch++;
    $('answer').replaceChildren();
    await api({action:'logout'});
    $('answer').replaceChildren(); status('Signed out.'); await refresh();
  }));
  $('new-draft').addEventListener('click', () => edit());
  ask.elements.family.addEventListener('change', () => {
    answerEpoch++;
    $('answer').replaceChildren();
  });
  submit(editor, async data => {
    if (!editable()) return;
    if (data.end < data.start) throw new Error('Effective end must be on or after effective start.');
    const epoch = draftEpoch;
    const payload = {action:'draft',...data};
    if (editId) {
      payload.id = editId;
      payload.revision = editRevision;
    } else {
      requestKey ??= crypto.randomUUID();
      payload.requestKey = requestKey;
    }
    if (!payload.sourceUrl) delete payload.sourceUrl;
    await api(payload);
    if (epoch === draftEpoch) edit();
    await refresh();
    status('Draft saved for review.');
  });
  submit(ask, async ({question,family}) => {
    if (!question.trim()) throw new Error('Enter a question before asking.');
    const epoch = ++answerEpoch;
    const output = $('answer');
    output.replaceChildren(node('p','Checking sample notices…'));
    try {
      const result = await api({action:'ask',question:question.trim(),mode: role === 'public' || family ? 'public' : 'staff'});
      if (epoch !== answerEpoch) return;
      output.replaceChildren(node('p', result.answer || 'No answer was returned. Check with the school for official details.','answer-text'));
      if (result.sources?.length) {
        const list = node('ul');
        for (const source of result.sources) {
          const item = node('li'); item.append(safeSource(source.title || 'Source',source.url)); list.append(item);
        }
        output.append(node('h3','Sources'),list);
      }
      status('');
    } catch (error) {
      if (epoch !== answerEpoch) return;
      output.replaceChildren(node('p','The staging answer service is unavailable. Try again.'));
      throw error;
    }
  });
  refresh().then(() => {
    const id = location.hash.startsWith('#notice-') && location.hash.slice(1);
    if (id) $(id)?.scrollIntoView({block:'start'});
  }).catch(error => { $('session').textContent='Could not check staging access.'; status(error.message,true); });
})();
