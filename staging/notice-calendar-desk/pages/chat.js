import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Head from 'next/head';
import ChatShell from '../components/chat/ChatShell.js';
import { coreApi } from '../lib/core/client.js';
import MessageList from '../components/chat/MessageList.js';
import MessageComposer from '../components/chat/MessageComposer.js';
import { createOpsAdapter } from '../lib/chat/adapter.js';
import {
  LEADERSHIP_SUGGESTIONS,
  STAFF_SUGGESTIONS
} from '../lib/chat/fixtures.js';
import {
  CHAT_STATES,
  WORKSPACES,
  getIstDateString,
  hasLeadershipRole,
  makeUuid
} from '../lib/chat/types.js';

const MAX_RENDERED_MESSAGES = 40;

export default function ChatPage() {
  const [sessionLoading, setSessionLoading] = useState(true);
  const [currentUser, setCurrentUser] = useState(null);
  const [authMode, setAuthMode] = useState(null);
  const [appWorkspaces, setAppWorkspaces] = useState(null);
  const [selectedDepartmentId, setSelectedDepartmentId] = useState('');
  const [workspace, setWorkspace] = useState(WORKSPACES.STAFF);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState(null);
  const [loggingIn, setLoggingIn] = useState(false);

  const [conversations, setConversations] = useState([]);
  const [activeConvId, setActiveConvId] = useState(() => makeUuid());
  const [messagesByConv, setMessagesByConv] = useState({});
  const [sending, setSending] = useState(false);
  const [statusAnnouncement, setStatusAnnouncement] = useState('');

  // Manual structured report fallback form state
  const [showManualForm, setShowManualForm] = useState(false);
  const [manualCompleted, setManualCompleted] = useState('');
  const [manualPending, setManualPending] = useState('');
  const [manualNotes, setManualNotes] = useState('');
  const [manualError, setManualError] = useState(null);

  const sessionEpochRef = useRef(0);

  const clearOperationalState = useCallback((reasonText = '') => {
    sessionEpochRef.current += 1;
    setCurrentUser(null);
    setAppWorkspaces(null);
    setAuthMode(null);
    setSelectedDepartmentId('');
    setConversations([]);
    setMessagesByConv({});
    setActiveConvId(makeUuid());
    setShowManualForm(false);
    setManualCompleted('');
    setManualPending('');
    setManualNotes('');
    setManualError(null);
    if (reasonText) setStatusAnnouncement(reasonText);
  }, []);

  const adapter = useMemo(
    () =>
      createOpsAdapter({
        onUnauthenticated: () => {
          clearOperationalState('Your session expired. Please sign in again.');
        }
      }),
    [clearOperationalState]
  );

  const loadConfirmationsIntoSession = useCallback(
    async (epoch) => {
      const confRes = await adapter.getConfirmations();
      if (epoch !== sessionEpochRef.current) return;
      const items = [...(confRes.pending || []), ...(confRes.recent || [])];
      if (items.length === 0) return;

      const convId = makeUuid();
      const restored = items
        .filter((c) => ['submit_daily_report', 'create_task', 'update_task_status'].includes(c.action))
        .map((c) => {
          const isReport = c.action === 'submit_daily_report';
          const text =
            c.state === 'executed'
              ? isReport
                ? 'Recently submitted report (restored from server).'
                : 'Recently completed task action (restored from server).'
              : isReport
                ? 'Pending report draft awaiting review (restored from server).'
                : 'Pending task confirmation awaiting approval (restored from server).';
          return {
            id: makeUuid(),
            role: 'assistant',
            status:
              c.state === 'executed'
                ? CHAT_STATES.COMPLETED
                : isReport
                  ? CHAT_STATES.DRAFT_READY
                  : CHAT_STATES.AWAITING_CONFIRMATION,
            text,
            confirmation: c
          };
        });

      if (restored.length > 0) {
        setConversations([{ id: convId, title: 'Restored session drafts' }]);
        setActiveConvId(convId);
        setMessagesByConv({ [convId]: restored });
      }
    },
    [adapter]
  );

  useEffect(() => {
    let active = true;
    const epoch = sessionEpochRef.current;
    adapter.getSession().then(async (res) => {
      if (!active || epoch !== sessionEpochRef.current) return;
      if (res.authenticated && res.user) {
        setCurrentUser(res.user);
        coreApi.workspace().then(w => { if (active && epoch === sessionEpochRef.current) setAppWorkspaces(w); })
          .catch(() => { if (active && epoch === sessionEpochRef.current) setStatusAnnouncement('Other workspaces could not be loaded.'); });
        setAuthMode(res.authMode);
        const depts = res.user.departments || [];
        setSelectedDepartmentId(depts[0]?.id || '');
        setWorkspace(hasLeadershipRole(res.user) ? WORKSPACES.LEADERSHIP : WORKSPACES.STAFF);
        await loadConfirmationsIntoSession(epoch);
      }
      setSessionLoading(false);
    });
    return () => {
      active = false;
    };
  }, [adapter, loadConfirmationsIntoSession]);

  async function handleLogin(e) {
    e.preventDefault();
    if (loggingIn) return;
    setLoggingIn(true);
    setLoginError(null);

    clearOperationalState();
    const epoch = sessionEpochRef.current;

    const res = await adapter.login({ email, password });
    setLoggingIn(false);
    if (epoch !== sessionEpochRef.current) return;

    if (!res.authenticated || !res.user) {
      setLoginError(res.error?.message || 'Sign-in unsuccessful.');
      return;
    }

    setPassword('');
    setCurrentUser(res.user);
    coreApi.workspace().then(w => { if (epoch === sessionEpochRef.current) setAppWorkspaces(w); })
      .catch(() => { if (epoch === sessionEpochRef.current) setStatusAnnouncement('Other workspaces could not be loaded.'); });
    setAuthMode(res.authMode);
    const depts = res.user.departments || [];
    setSelectedDepartmentId(depts[0]?.id || '');
    setWorkspace(hasLeadershipRole(res.user) ? WORKSPACES.LEADERSHIP : WORKSPACES.STAFF);
    setStatusAnnouncement(`Signed in as ${res.user.displayName}.`);
    await loadConfirmationsIntoSession(epoch);
  }

  async function handleSignOut() {
    const result = await adapter.logout();
    clearOperationalState(result.authenticated
      ? 'Sign-out could not be confirmed. You may still be signed in on this device.'
      : 'Signed out and cleared all session state.');
  }

  function handleNewConversation() {
    setActiveConvId(makeUuid());
    setStatusAnnouncement('Started a new conversation.');
  }

  async function handleSend(text, existingClientRequestId = null) {
    if (!currentUser || sending) return;
    const epoch = sessionEpochRef.current;
    const convId = activeConvId;
    const reqId = existingClientRequestId || makeUuid();

    if (!existingClientRequestId) {
      setMessagesByConv((prev) => ({
        ...prev,
        [convId]: [...(prev[convId] || []), { id: makeUuid(), role: 'user', text }]
      }));
      setConversations((prev) => {
        if (prev.some((c) => c.id === convId)) return prev;
        const title = text.length > 36 ? `${text.slice(0, 36)}...` : text;
        return [{ id: convId, title }, ...prev];
      });
    }

    setSending(true);
    setStatusAnnouncement('Processing your message...');

    const res = await adapter.sendChat({
      message: text,
      clientRequestId: reqId,
      conversationId: convId,
      departmentId: selectedDepartmentId || undefined
    });

    if (epoch !== sessionEpochRef.current) return;
    setSending(false);

    if (res.status === CHAT_STATES.INFERENCE_UNAVAILABLE) {
      setShowManualForm(true);
    }

    const assistantMsg = {
      id: res.messageId || makeUuid(),
      role: 'assistant',
      status: res.status,
      text: res.assistantMessage,
      actionProposal: res.actionProposal || null,
      confirmation: res.confirmation || null,
      result: res.result || null,
      sources: res.sources || [],
      inference: res.inference || null,
      error: res.error || null,
      originalText: text,
      clientRequestId: reqId
    };

    setMessagesByConv((prev) => ({
      ...prev,
      [convId]: [...(prev[convId] || []), assistantMsg]
    }));
    setStatusAnnouncement(
      res.status === CHAT_STATES.FAILED
        ? `Error: ${res.error?.message || 'Request failed'}`
        : 'Response ready.'
    );
  }

  async function handleManualReportSubmit(e) {
    e.preventDefault();
    setManualError(null);
    const completed = manualCompleted.split('\n').map((s) => s.trim()).filter(Boolean);
    const pending = manualPending.split('\n').map((s) => s.trim()).filter(Boolean);
    if (completed.length === 0 && pending.length === 0) {
      setManualError('Enter at least one completed or pending item.');
      return;
    }

    const res = await adapter.runAction({
      action: 'draft_daily_report',
      clientRequestId: makeUuid(),
      input: {
        ...(selectedDepartmentId ? { departmentId: selectedDepartmentId } : {}),
        reportDate: getIstDateString(),
        completed,
        pending,
        notes: manualNotes.trim(),
        followUps: pending.map((title) => ({ title }))
      }
    });

    if (res.error || !res.confirmation) {
      setManualError(res.error?.message || 'Could not create report draft.');
      return;
    }

    setShowManualForm(false);
    setManualCompleted('');
    setManualPending('');
    setManualNotes('');

    const convId = activeConvId;
    setMessagesByConv((prev) => ({
      ...prev,
      [convId]: [
        ...(prev[convId] || []),
        {
          id: makeUuid(),
          role: 'assistant',
          status: res.status,
          text: res.assistantMessage,
          actionProposal: res.actionProposal,
          confirmation: res.confirmation,
          sources: res.sources || []
        }
      ]
    }));
  }

  async function handleRedraftReport(oldConfirmationId, input) {
    const res = await adapter.runAction({
      action: 'draft_daily_report',
      input,
      clientRequestId: makeUuid()
    });
    if (res.confirmation) {
      const convId = activeConvId;
      setMessagesByConv((prev) => ({
        ...prev,
        [convId]: [
          ...(prev[convId] || []).map((m) =>
            m.confirmation?.confirmationId === oldConfirmationId
              ? { ...m, confirmation: { ...m.confirmation, state: 'superseded' } }
              : m
          ),
          {
            id: makeUuid(),
            role: 'assistant',
            status: res.status,
            text: 'Updated report draft ready for review.',
            actionProposal: res.actionProposal,
            confirmation: res.confirmation
          }
        ]
      }));
    }
    return res;
  }

  const activeMessages = (messagesByConv[activeConvId] || []).slice(-MAX_RENDERED_MESSAGES);
  const suggestions =
    workspace === WORKSPACES.LEADERSHIP && hasLeadershipRole(currentUser)
      ? LEADERSHIP_SUGGESTIONS
      : STAFF_SUGGESTIONS;

  return (
    <>
      <Head>
        <title>School Operations Demo — School Operations Chat</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </Head>

      <ChatShell
        workspace={workspace}
        onSelectWorkspace={(ws) => {
          setWorkspace(ws);
          handleNewConversation();
        }}
        conversations={conversations}
        activeConversationId={activeConvId}
        onSelectConversation={setActiveConvId}
        onNewConversation={handleNewConversation}
        currentUser={currentUser}
        authMode={authMode}
        selectedDepartmentId={selectedDepartmentId}
        onSelectDepartmentId={setSelectedDepartmentId}
        onSignOut={handleSignOut}
        appWorkspaces={appWorkspaces}
        onOpenManualReport={() => setShowManualForm((v) => !v)}
        statusAnnouncement={statusAnnouncement}
        composer={
          currentUser ? (
            <MessageComposer
              onSend={(t) => handleSend(t)}
              disabled={sending}
              placeholder={
                workspace === WORKSPACES.LEADERSHIP
                  ? 'Ask for today\'s operations summary or missing reports...'
                  : 'Type your daily update in English, Hindi, or Hinglish...'
              }
            />
          ) : null
        }
      >
        {sessionLoading ? (
          <div className="chat-container">
            <section className="empty-state" aria-label="Loading session">
              <p>Checking session...</p>
            </section>
          </div>
        ) : !currentUser ? (
          <div className="chat-container">
            <section className="empty-state" aria-label="Staff sign in">
              <h2>Sign in to School Operations Demo Operations</h2>
              <p>
                Enter your assigned school operations credentials. For local loopback testing with
                the synthetic test adapter, use an <code>@example.test</code> account.
              </p>
              {loginError && (
                <div className="alert-box" role="alert">
                  {loginError}
                </div>
              )}
              <form className="login-form" onSubmit={handleLogin}>
                <label>
                  <span>Work email</span>
                  <input
                    type="email"
                    className="item-input"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="maintenance@example.test"
                    required
                    autoComplete="username"
                  />
                </label>
                <label>
                  <span>Password</span>
                  <input
                    type="password"
                    className="item-input"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    autoComplete="current-password"
                  />
                </label>
                <div className="actions-row">
                  <button type="submit" className="btn" disabled={loggingIn}>
                    {loggingIn ? 'Signing in...' : 'Sign in'}
                  </button>
                </div>
              </form>
            </section>
          </div>
        ) : (
          <>
            {showManualForm && (
              <div className="chat-container">
                <section className="card" aria-label="Manual daily report form">
                  <h3>Manual Daily Report Form</h3>
                  {manualError && (
                    <div className="alert-box" role="alert">
                      {manualError}
                    </div>
                  )}
                  <form className="login-form" onSubmit={handleManualReportSubmit}>
                    <label>
                      <span>Completed activities (one per line)</span>
                      <textarea
                        className="composer-input"
                        rows={3}
                        value={manualCompleted}
                        onChange={(e) => setManualCompleted(e.target.value)}
                        placeholder="Cleaned 12 classrooms&#10;Repaired library light"
                      />
                    </label>
                    <label>
                      <span>Pending items / follow-up tasks (one per line)</span>
                      <textarea
                        className="composer-input"
                        rows={2}
                        value={manualPending}
                        onChange={(e) => setManualPending(e.target.value)}
                        placeholder="Second floor water cooler repair pending"
                      />
                    </label>
                    <label>
                      <span>Notes (optional)</span>
                      <input
                        className="item-input"
                        value={manualNotes}
                        onChange={(e) => setManualNotes(e.target.value)}
                      />
                    </label>
                    <div className="actions-row">
                      <button type="submit" className="btn">
                        Create Review Preview
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => setShowManualForm(false)}
                      >
                        Close Form
                      </button>
                    </div>
                  </form>
                </section>
              </div>
            )}

            {activeMessages.length === 0 ? (
              <div className="chat-container">
                <section className="empty-state" aria-label="Welcome">
                  <h2>
                    {workspace === WORKSPACES.LEADERSHIP
                      ? 'Good day — School Leadership Overview'
                      : 'Good day — How can I help with school operations?'}
                  </h2>
                  <p>
                    Type ordinary instructions in English, Hindi, or Hinglish. Every report or task
                    update shows a review card before anything is saved.
                  </p>
                  <div className="suggestion-grid">
                    {suggestions.map((s) => (
                      <button
                        key={s}
                        type="button"
                        className="btn btn-secondary suggestion-btn"
                        onClick={() => handleSend(s)}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </section>
              </div>
            ) : (
              <MessageList
                messages={activeMessages}
                onApproveConfirmation={(confirmationId) =>
                  adapter.decideConfirmation({ confirmationId, decision: 'approve' })
                }
                onCancelConfirmation={(confirmationId) =>
                  adapter.decideConfirmation({ confirmationId, decision: 'cancel' })
                }
                onRedraftReport={handleRedraftReport}
                onRefreshConfirmations={() => loadConfirmationsIntoSession(sessionEpochRef.current)}
                onRequestTaskStatus={(input) =>
                  adapter.runAction({
                    action: 'update_task_status',
                    input,
                    clientRequestId: makeUuid()
                  })
                }
                onConfirmTaskDecision={(confirmationId, decision) =>
                  adapter.decideConfirmation({ confirmationId, decision })
                }
                onOpenManualReport={() => setShowManualForm(true)}
                onSelectSuggestion={(s) => handleSend(s)}
                onRetryMessage={(t, reqId) => handleSend(t, reqId)}
              />
            )}
          </>
        )}
      </ChatShell>
    </>
  );
}
