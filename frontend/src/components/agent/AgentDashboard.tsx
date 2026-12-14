import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Panel } from '../common/Panel';
import { Building2, CalendarClock, Flame, Loader2, MessageSquare, RefreshCw, Users } from 'lucide-react';
import { messageFor } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { formatDateTime } from '../../lib/datetime';
import { getAgentDashboard, getMyConversations, type AgentDashboard as Stats, type ConversationRow } from '../../utils/agentMeApi';
import { Button } from '../common/Button';
import { LoadError } from '../common/LoadError';

const RECENT_THREADS = 5;

/**
 * One count. The number is whatever the server answered — including zero, which
 * is a real answer here rather than a placeholder. With no answer it spins while
 * loading and shows a dash once the read failed, never a zero.
 */
const Card: React.FC<{
  label: string;
  value: number | null;
  loading: boolean;
  hint: string;
  icon: React.ReactNode;
}> = ({ label, value, loading, hint, icon }) => (
  <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 shadow-xl space-y-2">
    <div className="flex items-center justify-between gap-2">
      <span className="text-xs text-slate-400 font-semibold">{label}</span>
      <span className="text-slate-500">{icon}</span>
    </div>
    <div className="text-2xl font-bold text-white font-mono">
      {value !== null ? value : loading ? <Loader2 className="w-5 h-5 animate-spin text-slate-600" /> : '—'}
    </div>
    <p className="text-2xs text-slate-500 leading-relaxed">{hint}</p>
  </div>
);

/**
 * The agent's own numbers. Every card is a real count over the leads currently
 * assigned to this agent and the appointments that belong to them — there is no
 * sample data behind this screen.
 */
export const AgentDashboard: React.FC = () => {
  const { user, organization } = useAuth();
  const navigate = useNavigate();
  const [stats, setStats] = useState<Stats | null>(null);
  const [threads, setThreads] = useState<ConversationRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [s, t] = await Promise.all([getAgentDashboard(), getMyConversations(RECENT_THREADS)]);
      setStats(s);
      setThreads(t);
      setError(null);
    } catch (e) {
      // Whatever loaded before stays on screen; the error says it may be out of date.
      setError(messageFor(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto text-slate-100">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-white tracking-tight">
            {user?.firstName ? `Welcome back, ${user.firstName}` : 'Your dashboard'}
          </h2>
          {/* Labelled, not a bare string: on its own under the greeting it read
              as a second copy of the person's name. The organization NAME is
              the only thing about the office an agent sees here — none of its
              other data — and it is the office their own session resolved to,
              never one they can ask for. */}
          <p className="text-xs text-slate-400 flex items-center gap-1.5 mt-0.5">
            <Building2 className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span className="text-slate-500">Organization</span>
            <span className="text-slate-300 font-semibold truncate">
              {organization?.name ?? '—'}
            </span>
          </p>
        </div>
        <Button variant="outline" onClick={() => void load()} disabled={loading} icon={<RefreshCw className={loading ? 'animate-spin' : ''} />}>
          Refresh
        </Button>
      </div>

      {error && (
        <LoadError
          variant="inline"
          title={stats === null ? "Couldn't load your dashboard" : "Couldn't refresh your dashboard"}
          message={error}
          onRetry={() => void load()}
          retrying={loading}
        />
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card
          label="My Active Leads"
          value={stats?.activeLeads ?? null}
          loading={loading}
          hint="Assigned to you and not closed or lost."
          icon={<Users className="w-4 h-4" />}
        />
        <Card
          label="New Leads"
          value={stats?.newLeads ?? null}
          loading={loading}
          hint="Assigned to you and not yet contacted."
          icon={<Flame className="w-4 h-4" />}
        />
        <Card
          label="Upcoming Appointments"
          value={stats?.upcomingAppointments ?? null}
          loading={loading}
          hint="Scheduled with you, from now onwards."
          icon={<CalendarClock className="w-4 h-4" />}
        />
        <Card
          label="Total Assigned Leads"
          value={stats?.totalAssignedLeads ?? null}
          loading={loading}
          hint="Everything currently in your name."
          icon={<Users className="w-4 h-4" />}
        />
      </div>

      {/* The chats that brought leads to this agent, newest first: the AI's
          qualification and the booking, before the agent takes it from there. */}
      <Panel
        title="Recent conversations"
        icon={<MessageSquare className="w-4 h-4 text-emerald-400" />}
        aside={
          <Button variant="link" onClick={() => navigate('/conversations')}>
            View all
          </Button>
        }
        className="min-h-56 max-h-80"
      >
        {threads === null ? (
          loading ? (
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading…
            </div>
          ) : (
            // The error above says why; no "no conversations yet" while we do not know.
            <p className="text-xs text-slate-500">Your conversations could not be loaded.</p>
          )
        ) : threads.length === 0 ? (
          <p className="text-xs text-slate-500">No text conversations with your leads yet.</p>
        ) : (
          <ul className="divide-y divide-slate-800/80">
            {threads.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => navigate(`/conversations?lead=${t.id}`)}
                  className="w-full text-left py-2.5 flex items-center justify-between gap-3 hover:bg-slate-800/40 rounded-lg px-2 -mx-2 cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white truncate">{t.leadName}</div>
                    <p className="text-xs text-slate-400 truncate">
                      {t.lastMessageDirection === 'inbound' && <span className="text-emerald-400 font-semibold">↩ </span>}
                      {t.lastMessageBody ?? ''}
                    </p>
                  </div>
                  <span className="text-2xs text-slate-500 shrink-0">
                    {t.lastMessageAt ? formatDateTime(t.lastMessageAt, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {/* Said plainly rather than left looking broken: the counts are real, and
          they are zero because nothing assigns leads to agents yet. */}
      {stats !== null && stats.totalAssignedLeads === 0 && (
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 text-xs text-slate-400 leading-relaxed">
          <span className="text-slate-300 font-semibold">Nothing assigned to you yet.</span> These
          counts are read straight from your office&apos;s records, so they will start moving the
          moment leads are assigned to you.
        </div>
      )}
    </div>
  );
};
