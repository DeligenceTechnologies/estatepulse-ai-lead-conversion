import {AlertTriangle, Download, MessageSquareText} from 'lucide-react';
import {useCallback, useEffect, useRef, useState} from 'react';
import {Button, CopyButton, Empty, StatusPill} from '@/components/ui';
import {ApiError, apiFetch} from '@/lib/api';
import {cx, dateTime} from '@/lib/format';
import type {DemoRequest} from './DemoCalls';

interface Line {
  who: 'ai' | 'visitor';
  text: string;
  at: string | null;
}

interface Transcript {
  status: 'none' | 'live' | 'processing' | 'ready' | 'empty';
  lines: Line[];
}

/** While the call is on, or its last lines are still arriving. */
const REFRESH_MS = 5_000;

/** Minutes and seconds into the call: "1:05". */
const clock = (at: string | null, start: string | null): string | null => {
  if (!at || !start) return null;
  const s = Math.max(0, Math.round((Date.parse(at) - Date.parse(start)) / 1000));
  return Number.isNaN(s) ? null : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** What the visitor and the AI said on one demo call. */
export const DemoTranscript = ({r}: {r: DemoRequest}) => {
  const [data, setData] = useState<Transcript | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const next = await apiFetch<Transcript>(`/admin/demo-calls/requests/${r.id}/transcript`);
      if (!alive.current) return;
      setData(next);
      setError(null);
    } catch (err) {
      if (alive.current) setError(err instanceof ApiError ? err.message : 'Could not load the transcript.');
    }
  }, [r.id]);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, [load]);

  const moving = !error && (data?.status === 'live' || data?.status === 'processing');
  useEffect(() => {
    if (!moving) return;
    const t = setTimeout(() => void load(), REFRESH_MS);
    return () => clearTimeout(t);
  }, [moving, data, load]);

  if (error) {
    return (
      <div role="alert" className="flex items-center gap-2 rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">
        <AlertTriangle size={14} className="shrink-0" /> {error}
        <button
          onClick={() => {
            setError(null);
            void load();
          }}
          className="ml-auto font-medium underline-offset-2 hover:underline"
        >
          Retry
        </button>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="space-y-3" aria-label="Loading the transcript">
        {[70, 50, 80, 45].map((w, i) => (
          <div key={w} className={cx('h-12 animate-pulse rounded-2xl bg-surface-2', i % 2 === 1 && 'ml-auto')} style={{width: `${w}%`}} />
        ))}
      </div>
    );
  }
  if (!data.lines.length) {
    return data.status === 'live' ? (
      <Empty icon={<MessageSquareText size={18} />} title="The call is on" body="Lines appear here as they are spoken." />
    ) : data.status === 'processing' ? (
      <Empty icon={<MessageSquareText size={18} />} title="Getting the transcript" body="The call just ended. This takes a moment." />
    ) : (
      <Empty icon={<MessageSquareText size={18} />} title="No transcript" body="Nothing was said on this call, or Telnyx no longer has it." />
    );
  }

  const visitor = r.firstName || 'Visitor';
  const asText = data.lines
    .map((l) => {
      const t = clock(l.at, r.answeredAt);
      return `${t ? `[${t}] ` : ''}${l.who === 'ai' ? 'AI' : visitor}: ${l.text}`;
    })
    .join('\n');
  const download = () => {
    const head = [`Homepage demo call: ${r.name ?? 'Visitor'}`, r.company, r.phone, dateTime(r.createdAt)].filter(Boolean).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`${head}\n\n${asText}\n`], {type: 'text/plain;charset=utf-8'}));
    a.download = `demo-call-${r.createdAt.slice(0, 10)}-${r.id.slice(-8)}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div>
      <div className="mb-4 flex items-center gap-2">
        {data.status === 'live' ? (
          <StatusPill tone="info">Live</StatusPill>
        ) : data.status === 'processing' ? (
          <StatusPill tone="info">Finishing</StatusPill>
        ) : (
          <span className="text-xs text-fg-subtle">
            {data.lines.length} {data.lines.length === 1 ? 'line' : 'lines'}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <CopyButton value={asText} label="Transcript" />
          <Button size="sm" onClick={download}>
            <Download size={14} /> Download
          </Button>
        </div>
      </div>
      <ol className="space-y-3">
        {data.lines.map((l, i) => {
          const t = clock(l.at, r.answeredAt);
          return (
            <li key={i} className={cx('flex flex-col', l.who === 'visitor' && 'items-end')}>
              <span className="mb-1 px-1 text-[11px] text-fg-subtle">
                {l.who === 'ai' ? 'AI' : visitor}
                {t && <span className="tnum"> · {t}</span>}
              </span>
              <p className={cx('max-w-[85%] rounded-2xl px-3.5 py-2 text-sm break-words whitespace-pre-wrap', l.who === 'ai' ? 'rounded-tl-sm bg-surface-2 text-fg-body' : 'rounded-tr-sm bg-brand-soft text-fg')}>
                {l.text}
              </p>
            </li>
          );
        })}
      </ol>
    </div>
  );
};
