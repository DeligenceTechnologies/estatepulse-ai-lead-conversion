import React, { useRef, useState } from 'react';
import { Send } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../lib/api';
import { sendChatMessage } from '../../utils/chatTakeoverApi';
import { Button } from '../common/Button';

/** As the server allows: about ten SMS segments. */
const MAX_CHARS = 1600;

/**
 * The agent's text box, for a chat they have taken over. A draft keeps one id
 * until its text changes or it goes out, so pressing Send again after an error
 * can never text the lead twice: the server sends a given id once.
 */
export const ChatComposer: React.FC<{ leadId: string; onSent: () => void }> = ({ leadId, onSent }) => {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const draftId = useRef(crypto.randomUUID());
  const fresh = () => {
    draftId.current = crypto.randomUUID();
  };

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const row = await sendChatMessage(leadId, draftId.current, body);
      fresh();
      if (row.deliveryStatus === 'failed') {
        toast.error('The text was not sent. Check the number and try again.');
      } else {
        setText('');
      }
      onSent();
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="p-4 border-t border-slate-800 flex items-end gap-2">
      <textarea
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          fresh();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void send();
          }
        }}
        maxLength={MAX_CHARS}
        rows={2}
        placeholder="Text the lead… (Enter to send, Shift+Enter for a new line)"
        className="flex-1 resize-none bg-slate-950 border border-slate-800 focus:border-emerald-500/60 rounded-xl px-3 py-2 text-xs text-slate-100 placeholder:text-slate-600 outline-none"
      />
      <Button onClick={() => void send()} disabled={!text.trim()} loading={sending} icon={<Send />}>
        Send
      </Button>
    </div>
  );
};
