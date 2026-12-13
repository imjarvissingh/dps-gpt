import React, { useState } from 'react';

export default function MessageComposer({
  onSend,
  disabled,
  placeholder = 'Type in English, Hindi, or Hinglish...'
}) {
  const [text, setText] = useState('');

  function submit() {
    const trimmed = text.trim();
    if (!trimmed || disabled) return;
    onSend(trimmed);
    setText('');
  }

  function handleKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }

  return (
    <div className="composer-wrap">
      <form
        className="composer-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label htmlFor="chat-composer-input" className="sr-only">
          Message School Operations Demo
        </label>
        <textarea
          id="chat-composer-input"
          className="composer-input"
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          disabled={disabled}
        />
        <button type="submit" className="btn" disabled={disabled || !text.trim()}>
          {disabled ? 'Sending...' : 'Send'}
        </button>
      </form>
    </div>
  );
}
