import type { Citation, MessageView, SseEvent } from '@kb/shared';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { AppConfig } from '../config';
import { getAccessToken } from '../auth/auth';
import { apiFetch } from '../api/http';
import { recoverTurn } from '../api/recover';
import { streamChat } from '../api/sse';
import { CitationText } from './CitationText';

type ChatMessage = Pick<MessageView, 'role' | 'content' | 'citations'>;

// The server gives a turn 280 seconds; recovery waits a little longer than that.
const RECOVERY_WINDOW_MS = 300_000;

const toChatMessage = (message: MessageView): ChatMessage => ({
  role: message.role,
  content: message.content,
  citations: message.citations,
});

export function ChatPanel(props: {
  config: AppConfig;
  sessionId?: string;
  initialMessages: MessageView[];
  onSession: (sessionId: string) => void;
  onCompleted: () => void;
}): React.JSX.Element {
  const [messages, setMessages] = useState<ChatMessage[]>(props.initialMessages);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [status, setStatus] = useState('');
  const currentCitations = useRef<Citation[]>([]);
  const activeRequest = useRef<AbortController | undefined>(undefined);
  const citationRequests = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    setMessages(props.initialMessages);
    setStreaming(false);
    setStatus('');
    currentCitations.current = [];
    return () => {
      activeRequest.current?.abort();
      activeRequest.current = undefined;
    };
  }, [props.initialMessages]);

  useLayoutEffect(() => {
    const requests = new AbortController();
    citationRequests.current = requests;
    // Cancel synchronously when the conversation leaves the screen, including on lock.
    return () => {
      requests.abort();
      citationRequests.current = undefined;
    };
  }, [props.initialMessages]);

  const openCitation = async (citation: Citation): Promise<void> => {
    const signal = citationRequests.current?.signal;
    if (signal === undefined) return;
    try {
      const response = await apiFetch(
        props.config,
        `/v1/documents/${encodeURIComponent(citation.documentId)}/download`,
        { signal },
      );
      const payload = (await response.json()) as { url: string };
      if (signal.aborted) return;
      window.open(payload.url, '_blank', 'noopener,noreferrer');
    } catch (cause) {
      if (!signal.aborted) {
        setStatus(
          cause instanceof Error ? cause.message : 'Could not open the citation',
        );
      }
    }
  };

  const handleEvent = (event: SseEvent): void => {
    if (event.type === 'session') {
      props.onSession(event.sessionId);
    } else if (event.type === 'tool_use') {
      setStatus(`Searching for “${String(event.input.query ?? '')}”…`);
    } else if (event.type === 'citation') {
      currentCitations.current.push({
        ref: event.ref,
        title: event.title,
        documentId: event.documentId,
        score: event.score,
        snippet: event.snippet,
      });
    } else if (event.type === 'text') {
      setStatus('');
      setMessages((current) => {
        const next = [...current];
        const last = next.at(-1);
        if (last?.role === 'assistant') {
          next[next.length - 1] = {
            ...last,
            content: last.content + event.delta,
            citations: [...currentCitations.current],
          };
        } else {
          next.push({
            role: 'assistant',
            content: event.delta,
            citations: [...currentCitations.current],
          });
        }
        return next;
      });
    } else if (event.type === 'error') {
      setStatus(event.message);
    } else if (event.type === 'done') {
      setStatus('');
    }
  };

  // The stream dropped after the server took the question, which keeps working and
  // saves the answer; read it back instead of leaving the turn half-shown.
  const recover = async (
    sessionId: string,
    question: string,
    startedAt: number,
    signal: AbortSignal,
  ): Promise<void> => {
    setStatus('Connection lost. Fetching the answer…');
    const result = await recoverTurn({
      config: props.config,
      sessionId,
      question,
      deadline: startedAt + RECOVERY_WINDOW_MS,
      signal,
      onPending: () =>
        setStatus('Connection lost. The answer is still being written…'),
    });
    if (signal.aborted) return;
    if (result.state === 'timeout') {
      setStatus(
        'The answer is taking longer than expected. Open this conversation again later to see it.',
      );
      return;
    }
    setMessages(result.messages.map(toChatMessage));
    if (result.state === 'answered') {
      setStatus('');
    } else {
      setStatus(
        'The connection dropped before your question was saved. Please send it again.',
      );
      setInput((current) => (current === '' ? question : current));
    }
  };

  const submit = async (): Promise<void> => {
    const message = input.trim();
    if (message === '' || activeRequest.current !== undefined) return;
    const request = new AbortController();
    activeRequest.current = request;
    let receivedSession = false;
    let serverSessionId: string | undefined;
    let finished = false;
    const startedAt = Date.now();
    let notified = false;
    const notifyCompleted = (): void => {
      if (notified) return;
      notified = true;
      props.onCompleted();
    };
    request.signal.addEventListener(
      'abort',
      () => {
        // The backend has created this session even if navigation hides its answer.
        if (receivedSession) notifyCompleted();
      },
      { once: true },
    );
    setInput('');
    setMessages((current) => [
      ...current,
      { role: 'user', content: message, citations: [] },
    ]);
    setStreaming(true);
    setStatus('Thinking…');
    currentCitations.current = [];
    try {
      const token = await getAccessToken(props.config);
      if (request.signal.aborted) return;
      try {
        await streamChat({
          url: props.config.chatUrl,
          accessToken: token,
          ...(props.sessionId === undefined
            ? {}
            : { sessionId: props.sessionId }),
          message,
          signal: request.signal,
          onEvent: (event) => {
            if (request.signal.aborted) return;
            if (event.type === 'session') {
              receivedSession = true;
              serverSessionId = event.sessionId;
            }
            if (event.type === 'done' || event.type === 'error') {
              finished = true;
            }
            handleEvent(event);
            if (event.type === 'done') notifyCompleted();
          },
        });
      } catch (cause) {
        if (request.signal.aborted || serverSessionId === undefined) {
          throw cause;
        }
        // Dropped after the server took the question: recovered below.
      }
      if (
        !finished &&
        serverSessionId !== undefined &&
        !request.signal.aborted
      ) {
        await recover(serverSessionId, message, startedAt, request.signal);
      }
    } catch (cause) {
      if (!request.signal.aborted) {
        setStatus(
          cause instanceof Error ? cause.message : 'The chat request failed',
        );
      }
    } finally {
      if (receivedSession) notifyCompleted();
      if (activeRequest.current === request) {
        activeRequest.current = undefined;
        setStreaming(false);
      }
    }
  };

  return (
    <section className="panel chat-panel">
      <div className="messages" aria-live="polite">
        {messages.length === 0 ? (
          <div className="empty-state">
            <p className="eyebrow">Grounded answers</p>
            <h2>Ask your company knowledge base</h2>
            <p>Answers stream in with links to the supporting source files.</p>
          </div>
        ) : (
          messages.map((message, index) => (
            <article
              key={`${message.role}-${index}`}
              className={`message ${message.role}`}
            >
              <span className="message-label">
                {message.role === 'user' ? 'You' : 'Assistant'}
              </span>
              {message.role === 'user' ? (
                <p>{message.content}</p>
              ) : (
                <CitationText
                  text={message.content}
                  citations={message.citations}
                  onOpen={(citation) => void openCitation(citation)}
                />
              )}
            </article>
          ))
        )}
        {status === '' ? null : <p className="stream-status">{status}</p>}
      </div>
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <textarea
          value={input}
          maxLength={8000}
          placeholder="Ask a question about company documents…"
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void submit();
            }
          }}
        />
        <button type="submit" disabled={streaming || input.trim() === ''}>
          {streaming ? 'Working…' : 'Send'}
        </button>
      </form>
    </section>
  );
}
