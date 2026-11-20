// Systray bell (0156): the owner's and the admins' notices — a person locked out after 5 wrong PINs (for
// how long, or until unlocked), an owner who recovered his account by a code. Drawn only when the caller
// has notices (a worker never has any). Opening the menu marks them read; a row opens the person.
// Times: relative, from the server's instant (chatter/time.ts, Casablanca).
import type { noticesMine, OpOutput } from "@erp/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { useApiClient, useLazyOp } from "../api/query";
import { relativeTime } from "../views/chatter/time";
import { Dropdown } from "../views/Dropdown";
import { BellIcon } from "../views/icons-shell";

const loadOps = () => import("./notice-op");
const loadMine = () => loadOps().then((m) => m.noticesMine);

type Notice = OpOutput<typeof noticesMine>[number];

function MarkRead({ unread }: { unread: number }) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (unread === 0) return;
    void loadOps()
      .then((m) => client.callOp(m.noticesRead, {}))
      .then(() => queryClient.invalidateQueries({ queryKey: ["notices.mine"] }))
      .catch(() => undefined);
  }, [unread, client, queryClient]);
  return null;
}

export function NoticeMenu() {
  const { t } = useTranslation("shell");
  const q = useLazyOp<typeof noticesMine>("notices.mine", loadMine, {});
  // The clock of the relative times: read once, like the chatter's.
  const [now] = useState(() => new Date());
  const rows: Notice[] = q.data ?? [];
  if (rows.length === 0) return null;
  const unread = rows.filter((r) => !r.read).length;
  return (
    <Dropdown
      label={t("systray.notices")}
      align="end"
      buttonClassName="o-navbar__item o-navbar__icon"
      menuClassName="o-menu o-activity-menu"
      button={
        <>
          <BellIcon />
          {unread > 0 && <span className="o-systray-counter">{unread}</span>}
        </>
      }
    >
      {(close) => (
        <>
          <MarkRead unread={unread} />
          {rows.map((n) => (
            <Link
              key={n.id}
              to={`/a/parametres/utilisateurs/${encodeURIComponent(n.subjectUserId)}`}
              className="o-activity-menu__group o-notice"
              data-unread={n.read ? undefined : "true"}
              role="menuitem"
              tabIndex={-1}
              data-menu-focus
              onClick={() => close()}
            >
              <BellIcon className="o-activity-menu__icon" />
              <div>
                <div className="o-activity-menu__title">
                  {n.kind === "owner_recovered"
                    ? t("notices.recovered", { name: n.subjectName })
                    : n.kind === "recovery_email_set"
                      ? t("notices.emailSet", { name: n.subjectName })
                      : n.lockMinutes === null
                        ? t("notices.lockedUntilUnlocked", {
                            name: n.subjectName,
                          })
                        : t("notices.lockedFor", {
                            name: n.subjectName,
                            count: n.lockMinutes,
                          })}
                </div>
                <div className="o-activity-menu__counts">
                  {relativeTime(n.createdAt, now)}
                </div>
              </div>
            </Link>
          ))}
        </>
      )}
    </Dropdown>
  );
}
