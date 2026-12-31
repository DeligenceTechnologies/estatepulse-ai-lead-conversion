import React, { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Trash2 } from "lucide-react";
import { ApiError } from "../../lib/api";
import { displayName } from "../../context/AuthContext";
import {
  getRemovalImpact,
  type RemovalImpact,
  type TeamMember,
} from "../../utils/usersApi";
import { ConfirmDialog } from "../common/ConfirmDialog";

const count = (n: number, one: string, many: string): string =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * What deleting a member leaves without a person, one line each; empty when they hold nothing.
 * The database only unlinks these (the leads, chats and meetings themselves stay), so each line
 * says where the work goes.
 */
export const removalLines = ({
  leads,
  openLeads,
  takenOverChats,
  upcomingMeetings,
}: RemovalImpact): string[] => {
  const lines: string[] = [];
  if (leads > 0) {
    const which = openLeads === leads ? "open " : openLeads === 0 ? "closed " : "";
    const some = openLeads > 0 && openLeads < leads ? ` (${openLeads.toLocaleString()} open)` : "";
    lines.push(`${leads.toLocaleString()} ${which}${leads === 1 ? "lead" : "leads"} will be unassigned${some}.`);
  }
  if (takenOverChats > 0) {
    lines.push(`${count(takenOverChats, "chat they took over goes", "chats they took over go")} back to the AI.`);
  }
  if (upcomingMeetings > 0) {
    lines.push(`${count(upcomingMeetings, "upcoming meeting", "upcoming meetings")} will have no host here.`);
  }
  return lines;
};

export type RemovalCheck =
  | { state: "loading" }
  | { state: "known"; impact: RemovalImpact }
  /** The server would refuse the delete (not an Owner, the last Owner): say why, offer no Delete. */
  | { state: "refused"; reason: string }
  /** The check itself failed. Deleting is still theirs to choose, told what it may leave behind. */
  | { state: "unknown" };

/** The popup's words for each answer of the check. Apart from the popup so every answer can be rendered in a test. */
export const RemovalNotice: React.FC<{ name: string; check: RemovalCheck }> = ({
  name,
  check,
}) => {
  const lines = check.state === "known" ? removalLines(check.impact) : [];
  return (
    <>
      {check.state === "refused" ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-rose-200"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
          <span>
            <span className="font-semibold text-rose-100">
              {name} can't be deleted.
            </span>{" "}
            {check.reason}
          </span>
        </div>
      ) : (
        <>
          <p>
            Their account is deleted for good.
          </p>

          {check.state === "loading" && (
            <p className="flex items-center gap-1.5 text-slate-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Checking their leads…
            </p>
          )}

          {check.state === "unknown" && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
              <span>
                We couldn't check their leads. Any leads they have will be unassigned.
              </span>
            </div>
          )}

          {check.state === "known" &&
            (lines.length > 0 ? (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-amber-100 space-y-2">
                <ul className="list-disc pl-5 space-y-1.5 leading-relaxed">
                  {lines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
                {check.impact.leads > 0 && (
                  <p className="text-amber-200/90">
                    Reassign them in Leads first to keep an agent on them.
                  </p>
                )}
              </div>
            ) : (
              <p className="flex items-start gap-1.5 text-slate-400">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5 text-emerald-400" />
                No leads, chats or meetings are affected.
              </p>
            ))}
        </>
      )}
    </>
  );
};

/**
 * "Delete this member?" with what it really does: their leads, the chats they took over and their
 * upcoming meetings are left without a person, which the server counts first (GET /user/:id/removal).
 */
export const DeleteMemberDialog: React.FC<{
  member: TeamMember;
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
}> = ({ member, onConfirm, onClose }) => {
  const name = displayName(member);
  const [check, setCheck] = useState<RemovalCheck>({ state: "loading" });

  useEffect(() => {
    let live = true;
    getRemovalImpact(member.id)
      .then((impact) => live && setCheck({ state: "known", impact }))
      .catch((e: unknown) => {
        if (!live) return;
        const refused =
          e instanceof ApiError &&
          e.status >= 400 &&
          e.status < 500 &&
          e.status !== 408 &&
          e.status !== 429;
        setCheck(
          refused
            ? { state: "refused", reason: e.message }
            : { state: "unknown" },
        );
      });
    return () => {
      live = false;
    };
  }, [member.id]);

  const lines = check.state === "known" ? removalLines(check.impact) : [];

  return (
    <ConfirmDialog
      title={`Delete ${name}?`}
      icon={<Trash2 className="w-4 h-4 text-rose-400 mt-0.5 shrink-0" />}
      tone="danger"
      confirmLabel={lines.length > 0 ? "Delete anyway" : "Delete"}
      confirmIcon={<Trash2 />}
      confirmDisabled={check.state === "loading" || check.state === "refused"}
      onConfirm={onConfirm}
      onCancel={onClose}
      onDone={onClose}
    >
      <RemovalNotice name={name} check={check} />
    </ConfirmDialog>
  );
};
