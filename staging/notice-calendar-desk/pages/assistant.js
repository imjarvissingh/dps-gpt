import { useCallback, useEffect, useRef, useState } from 'react';
import Head from 'next/head';
import s from '../styles/att.module.css';
import c from '../styles/conv.module.css';
import Gate, { campusesOf } from '../components/att/Gate.js';
import MessageComposer from '../components/chat/MessageComposer.js';
import { canUseAssistant, destinations } from '../lib/app/workspaces.mjs';
import { visibleSuggestions } from '../lib/conv/actions-public.mjs';
import { createConvClient, MAX_MESSAGE_LENGTH, newRequestId } from '../lib/conv/client.js';
import { classifyResponse } from '../components/conv/viewModel.mjs';
import {
  ClarificationCard,
  DepartmentScheduleCard,
  ErrorEnvelopeCard,
  InfoSummaryCard,
  NavigationCard,
  OwnScheduleCard,
  ScheduleHistoryCard
} from '../components/conv/ResultCards.js';
import ScheduleProposalCard from '../components/conv/ScheduleProposalCard.js';

const MAX_MESSAGES = 40;

function appendMessage(list, item) {
  const next = [...list, item];
  return next.length > MAX_MESSAGES ? next.slice(next.length - MAX_MESSAGES) : next;
}

function AssistantWorkspace({ ws, user, logout, expire }) {
  const [conversationId, setConversationId] = useState(() => newRequestId());
  const [messages, setMessages] = useState([]);
  const [pendingContext, setPendingContext] = useState(null);
  const [proposalStates, setProposalStates] = useState({});
  const [busy, setBusy] = useState(false);
  const [composerError, setComposerError] = useState('');
  const [announcement, setAnnouncement] = useState('');

  const epochRef = useRef(0);
  const inFlightConfirmRef = useRef(new Set());
  const decisionsRef = useRef(new Map());
  const lastRetryRef = useRef(null);
  const newestHeadingRef = useRef(null);

  const campuses = campusesOf(ws);
  const campusName = campuses[0]?.name ?? ws?.tenants?.[0]?.name ?? 'Campus';
  const suggestions = visibleSuggestions(ws, 4);
  const workspaceLinks = destinations(ws).filter(d => d.href !== '/assistant');

  const clearConversation = useCallback(() => {
    epochRef.current += 1;
    inFlightConfirmRef.current.clear();
    decisionsRef.current = new Map();
    lastRetryRef.current = null;
    setConversationId(newRequestId());
    setMessages([]);
    setPendingContext(null);
    setProposalStates({});
    setBusy(false);
    setComposerError('');
    setAnnouncement('Started a new conversation.');
  }, []);

  // Clear ephemeral state on unmount or BFCache restore after sign-out.
  useEffect(() => {
    const handlePageShow = e => {
      if (e.persisted) clearConversation();
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, [clearConversation]);

  const handleUnauthenticated = useCallback(() => {
    clearConversation();
    expire?.();
  }, [clearConversation, expire]);

  const clientRef = useRef(null);
  if (!clientRef.current) {
    clientRef.current = createConvClient({ onUnauthenticated: handleUnauthenticated });
  }

  useEffect(() => {
    if (messages.length > 0 && messages[messages.length - 1].role === 'assistant') {
      newestHeadingRef.current?.focus();
    }
  }, [messages]);

  async function submitTurn({ text, contextOverride, supersedeConfirmationId, reuseRequestId }) {
    if (busy) return;
    const trimmed = text ? text.trim() : '';
    if (text !== undefined && text !== null && !trimmed && !contextOverride) {
      setComposerError('Enter a message before sending.');
      return;
    }
    if (trimmed.length > MAX_MESSAGE_LENGTH) {
      setComposerError(`Keep your message within ${MAX_MESSAGE_LENGTH} characters.`);
      return;
    }

    setComposerError('');
    const epoch = epochRef.current;
    const reqId = reuseRequestId || newRequestId();
    const contextToSend = contextOverride ?? pendingContext ?? undefined;
    lastRetryRef.current = { text: trimmed || undefined, contextOverride: contextToSend, supersedeConfirmationId, reqId };

    if (trimmed) {
      setMessages(prev => appendMessage(prev, { id: 'u-' + reqId, role: 'user', text: trimmed }));
    }

    setBusy(true);
    setAnnouncement('Sending request…');

    const res = await clientRef.current.sendMessage({
      message: trimmed || undefined,
      context: contextToSend,
      clientRequestId: reqId,
      conversationId
    });

    if (epoch !== epochRef.current) return;
    setBusy(false);

    if (!res.ok) {
      if (res.httpStatus === 401) {
        return;
      }
      const errMsg = res.data?.error?.message ?? 'The request failed. Please try again.';
      setMessages(prev => appendMessage(prev, {
        id: 'e-' + reqId,
        role: 'assistant',
        kind: 'error',
        error: res.data.error
      }));
      setAnnouncement(errMsg);
      return;
    }

    const body = res.data;
    const kind = classifyResponse(body);
    setPendingContext(body.status === 'clarification_required' ? (body.context ?? null) : null);

    if (supersedeConfirmationId && kind === 'proposal') {
      setProposalStates(prev => ({
        ...prev,
        [supersedeConfirmationId]: { ...prev[supersedeConfirmationId], superseded: true }
      }));
    }

    setMessages(prev => appendMessage(prev, {
      id: body.messageId || ('a-' + reqId),
      role: 'assistant',
      kind,
      payload: body
    }));
    setAnnouncement(body.assistantMessage || 'Response received.');
  }

  async function handleConfirmDecision(confirmationId, decision) {
    if (!confirmationId || !['approve', 'cancel'].includes(decision) || inFlightConfirmRef.current.has(confirmationId)) return;
    const original = decisionsRef.current.get(confirmationId);
    if (original && original !== decision) return;
    if (!original) decisionsRef.current = new Map([...decisionsRef.current, [confirmationId, decision]]);
    inFlightConfirmRef.current.add(confirmationId);
    const epoch = epochRef.current;

    setProposalStates(prev => ({
      ...prev,
      [confirmationId]: { ...prev[confirmationId], originalDecision: decision, inFlight: decision, errorMessage: '', errorCode: null }
    }));
    setAnnouncement(decision === 'cancel' ? 'Cancelling review…' : 'Publishing schedule change…');

    const res = await clientRef.current.confirmProposal({ confirmationId, decision });
    inFlightConfirmRef.current.delete(confirmationId);
    if (epoch !== epochRef.current) return;

    if (!res.ok) {
      if (res.httpStatus === 401) {
        return;
      }
      const err = res.data?.error ?? { code: 'service_unavailable', message: 'The request failed.' };
      setProposalStates(prev => ({
        ...prev,
        [confirmationId]: {
          ...prev[confirmationId],
          inFlight: null,
          errorCode: err.code,
          errorMessage: err.message
        }
      }));
      setAnnouncement(err.message);
      return;
    }

    const { confirmation, result } = res.data;
    const isCancelled = confirmation?.state === 'cancelled' || result?.cancelled === true;
    const isExecuted = confirmation?.state === 'executed' && Boolean(result?.schedule);

    setProposalStates(prev => ({
      ...prev,
      [confirmationId]: {
        ...prev[confirmationId],
        inFlight: null,
        errorCode: null,
        errorMessage: '',
        cancelled: isCancelled,
        confirmation,
        result
      }
    }));

    if (isExecuted) {
      setAnnouncement(result.replayed ? 'Already saved. No second change was applied.' : 'Schedule change published.');
    } else if (isCancelled) {
      setAnnouncement('Proposal cancelled. Nothing was published.');
    }
  }

  async function handleSignOutClick() {
    clearConversation();
    await logout?.();
  }

  return (
    <div className={c.assistantRoot}>
      <div className={c.workspaceHeader}>
        <p className={c.identityLine}>
          Signed in as {user?.displayName ?? 'User'} · {campusName}
        </p>
        <div className={c.actionsRow}>
          <button type="button" onClick={clearConversation} disabled={busy}>
            New conversation
          </button>
          <button type="button" onClick={handleSignOutClick}>
            Sign out &amp; clear session
          </button>
        </div>
      </div>

      <p className={s.sr} role="status" aria-live="polite">
        {announcement}
      </p>

      <div className={c.thread} aria-label="Conversation">
        {messages.length === 0 && (
          <section className={c.homeCard} aria-labelledby="assistant-home-h">
            <h2 id="assistant-home-h">How can I help with schedules?</h2>
            <p className={c.boundariesLine}>
              I can show schedules and history and prepare a department working-hours change.
              I cannot change access, records or money.
            </p>
            {suggestions.length > 0 && (
              <div className={c.suggestionsGrid} role="group" aria-label="Suggested requests">
                {suggestions.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    className={c.suggestionBtn}
                    disabled={busy}
                    onClick={() => submitTurn({ text: item.examples[0] })}
                  >
                    <span>{item.label}</span>
                    {item.labelHi && (
                      <span lang="hi" className={c.suggestionHi}>{item.labelHi}</span>
                    )}
                  </button>
                ))}
              </div>
            )}
            {workspaceLinks.length > 0 && (
              <div className={c.linkRow} aria-label="Structured workspaces">
                {workspaceLinks.map(link => (
                  <a key={link.href} href={link.href} className={s.linkbtn}>
                    {link.label}
                  </a>
                ))}
              </div>
            )}
          </section>
        )}

        {messages.map((msg, idx) => {
          const isLastAssistant = msg.role === 'assistant' && idx === messages.length - 1;
          const headingRef = isLastAssistant ? newestHeadingRef : undefined;
          const headingId = `msg-h-${msg.id}`;

          if (msg.role === 'user') {
            return (
              <div key={msg.id} className={`${c.turn} ${c.userTurn}`}>
                <div className={c.userBubble}>{msg.text}</div>
              </div>
            );
          }

          if (msg.kind === 'error') {
            return (
              <div key={msg.id} className={`${c.turn} ${c.assistantTurn}`}>
                <div className={c.assistantBlock}>
                  <ErrorEnvelopeCard
                    id={headingId}
                    headingRef={headingRef}
                    error={msg.error}
                    onRetry={lastRetryRef.current ? () => submitTurn({
                      ...lastRetryRef.current,
                      reuseRequestId: lastRetryRef.current.reqId
                    }) : undefined}
                  />
                </div>
              </div>
            );
          }

          const body = msg.payload;
          const conf = body.confirmation;
          const mergedConfirmation = conf && proposalStates[conf.confirmationId]?.confirmation
            ? proposalStates[conf.confirmationId].confirmation
            : conf;

          return (
            <div key={msg.id} className={`${c.turn} ${c.assistantTurn}`}>
              <div className={c.assistantBlock}>
                {msg.kind === 'clarification' && (
                  <ClarificationCard
                    id={headingId}
                    headingRef={headingRef}
                    message={body.assistantMessage}
                    links={body.links}
                  />
                )}
                {msg.kind === 'navigation' && (
                  <NavigationCard
                    id={headingId}
                    headingRef={headingRef}
                    message={body.assistantMessage}
                    result={body.result}
                    links={body.links}
                  />
                )}
                {msg.kind === 'my_schedule' && (
                  <OwnScheduleCard
                    id={headingId}
                    headingRef={headingRef}
                    message={body.assistantMessage}
                    result={body.result}
                    links={body.links}
                  />
                )}
                {msg.kind === 'department_schedule' && (
                  <DepartmentScheduleCard
                    id={headingId}
                    headingRef={headingRef}
                    message={body.assistantMessage}
                    result={body.result}
                    links={body.links}
                  />
                )}
                {msg.kind === 'schedule_history' && (
                  <ScheduleHistoryCard
                    id={headingId}
                    headingRef={headingRef}
                    message={body.assistantMessage}
                    result={body.result}
                    links={body.links}
                  />
                )}
                {(msg.kind === 'info' || msg.kind === 'unknown') && (
                  <InfoSummaryCard
                    id={headingId}
                    headingRef={headingRef}
                    message={body.assistantMessage}
                    links={body.links}
                  />
                )}
                {(msg.kind === 'proposal' || msg.kind === 'publication' || msg.kind === 'cancelled') && mergedConfirmation && (
                  <ScheduleProposalCard
                    id={headingId}
                    headingRef={headingRef}
                    confirmation={mergedConfirmation}
                    campusName={campusName}
                    localState={proposalStates[mergedConfirmation.confirmationId]}
                    onConfirm={cid => handleConfirmDecision(cid, 'approve')}
                    onCancel={cid => handleConfirmDecision(cid, 'cancel')}
                    onCheckAgain={cid => handleConfirmDecision(cid, decisionsRef.current.get(cid))}
                    onEditSubmit={(cid, ctx) => submitTurn({
                      contextOverride: ctx,
                      supersedeConfirmationId: cid
                    })}
                    onPrepareAgain={(cid, ctx) => submitTurn({
                      contextOverride: ctx,
                      supersedeConfirmationId: cid
                    })}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className={c.composerRegion}>
        {composerError && <p className={s.error} role="alert">{composerError}</p>}
        <MessageComposer
          disabled={busy}
          placeholder="Ask about schedules or request a working-hours change (max 500 chars)…"
          onSend={text => submitTurn({ text })}
        />
        <p className={c.composerHint}>
          Enter to send, Shift+Enter for a new line. Maximum 500 characters.
        </p>
      </div>
    </div>
  );
}

export default function AssistantPage() {
  return (
    <>
      <Head>
        <title>Assistant · सहायक — School Operations Demo</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </Head>
      <Gate
        title="Assistant · सहायक"
        current="/assistant"
        allow={canUseAssistant}
        denied={{
          title: 'Assistant unavailable',
          text: 'Your current account does not have an active single-tenant employee, schedule, or campus workspace.',
          href: '/public',
          link: 'Open Public Info'
        }}
      >
        {({ ws, user, logout, expire }) => (
          <AssistantWorkspace ws={ws} user={user} logout={logout} expire={expire} />
        )}
      </Gate>
    </>
  );
}
