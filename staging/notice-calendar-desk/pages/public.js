import React, { useMemo, useState } from 'react';
import Head from 'next/head';
import ChatShell from '../components/chat/ChatShell.js';
import MessageList from '../components/chat/MessageList.js';
import MessageComposer from '../components/chat/MessageComposer.js';
import { createOpsAdapter } from '../lib/chat/adapter.js';
import { PUBLIC_CATEGORIES } from '../lib/public/knowledge.js';
import { WORKSPACES, makeUuid } from '../lib/chat/types.js';

const PUBLIC_PROMPTS = [
  'What are the school timings?',
  'How do admissions work?',
  'What facilities does the school have?',
  'प्रवेश और स्कूल समय की जानकारी दें।'
];

export default function PublicSchoolPage() {
  const adapter = useMemo(() => createOpsAdapter(), []);
  const [messages, setMessages] = useState([]);
  const [selectedCategory, setSelectedCategory] = useState('');
  const [convId, setConvId] = useState(() => makeUuid());
  const [sending, setSending] = useState(false);
  const [statusAnnouncement, setStatusAnnouncement] = useState('');

  function handleNewConversation() {
    setMessages([]);
    setConvId(makeUuid());
    setStatusAnnouncement('Cleared public conversation.');
  }

  async function handleSend(text, overrideCategory = selectedCategory) {
    if (sending) return;
    setMessages((prev) => [...prev, { id: makeUuid(), role: 'user', text }]);
    setSending(true);
    setStatusAnnouncement('Searching public school information...');

    // Query bounded fictional public knowledge base; also check Notice Desk if asking about live circulars
    const res = await adapter.askPublicKnowledge(text, overrideCategory || null);
    setSending(false);

    if (!res.ok) {
      setMessages((prev) => [
        ...prev,
        {
          id: makeUuid(),
          role: 'assistant',
          status: 'failed',
          text: res.error?.message || 'Unable to retrieve public information right now.',
          error: res.error
        }
      ]);
      setStatusAnnouncement('Public information request failed.');
      return;
    }

    const payload = res.data || {};
    const sources = (payload.sources || []).map((s) => ({
      title: `${s.source} (${s.category} · Updated ${s.updatedAt})`
    }));

    setMessages((prev) => [
      ...prev,
      {
        id: makeUuid(),
        role: 'assistant',
        status: 'completed',
        text: payload.answer,
        sources,
        isFictionalPublic: Boolean(payload.isFictionalDemo),
        suggestions: PUBLIC_PROMPTS
      }
    ]);
    setStatusAnnouncement('Public information response ready.');
  }

  return (
    <>
      <Head>
        <title>School Operations Demo — Public School Information</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </Head>

      <ChatShell
        workspace={WORKSPACES.PUBLIC}
        conversations={[]}
        activeConversationId={convId}
        onSelectConversation={() => {}}
        onNewConversation={handleNewConversation}
        currentUser={null}
        statusAnnouncement={statusAnnouncement}
        composer={
          <MessageComposer
            onSend={(t) => handleSend(t)}
            disabled={sending}
            placeholder="Ask about school overview, admissions, facilities, calendar, or FAQs..."
          />
        }
      >
        <div className="chat-container">
          <div className="actions-row" role="group" aria-label="Filter by topic">
            <button
              type="button"
              className={`btn btn-sm ${selectedCategory === '' ? '' : 'btn-secondary'}`}
              onClick={() => setSelectedCategory('')}
            >
              All topics
            </button>
            {PUBLIC_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                className={`btn btn-sm ${selectedCategory === cat ? '' : 'btn-secondary'}`}
                onClick={() => setSelectedCategory(cat)}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {messages.length === 0 ? (
          <div className="chat-container">
            <section className="empty-state" aria-label="Public school information">
              <h2>Public School Information (Fictional Demo)</h2>
              <p>
                Ask about school overview, admissions process, facilities, public notices, calendar,
                or parent FAQs in English, Hindi, or Hinglish. All answers here use fictional
                demonstration records and never access staff reports or student data.
              </p>
              <div className="suggestion-grid">
                {PUBLIC_PROMPTS.map((s) => (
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
            messages={messages}
            onSelectSuggestion={(s) => handleSend(s)}
            onRetryMessage={(t) => handleSend(t)}
          />
        )}
      </ChatShell>
    </>
  );
}
