import { useAtomValue, useSetAtom } from "jotai";
import { Button } from "@ui-sdk/react/button";
import { HoverCard, HoverCardContent } from "@ui-sdk/react/hover-card";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { OverlayHost } from "@ui-sdk/react/overlays";
import { ToastRegion } from "@ui-sdk/react/toast";
import { Tooltip, TooltipContent } from "@ui-sdk/react/tooltip";
import { restart } from "../../actions.ts";
import { selectSiteAtom, showCommandAtom } from "../../atoms/detail.ts";
import { actorAtom, sessionStateAtom, signedInAtom, signOut } from "../../atoms/session.ts";
import { sitesErrorAtom } from "../../atoms/sites.ts";
import { centralLinksAtom, centralProblemsQueryAtom, centralStatusQueryAtom } from "../../atoms/central.ts";
import { centralStatusQuery, fleetProblemsQuery } from "../../atoms/fleet-queries.ts";
import { SimulatePanel } from "../simulate/SimulatePanel.tsx";
import { simulatePanel } from "../simulate/targets.ts";
import { CheckTip, SeenDetail } from "../site-table/cells.tsx";
import { checkTip, rowMenu, seenCard } from "../site-table/cellParts.ts";
import { LiveTable } from "../site-table/LiveTable.tsx";
import { Boundary } from "../boundary/Boundary.tsx";
import { CentralCard } from "./CentralCard.tsx";
import { Crumbs, Mark } from "./Headline.tsx";
import { asAdmin, signInDialog } from "../login/Login.tsx";

const CENTRAL_KEYS = [centralStatusQuery().queryKey, fleetProblemsQuery().queryKey];
const CENTRAL_ATOMS = [centralStatusQueryAtom, centralProblemsQueryAtom];

export function Dashboard() {
  const signedIn = useAtomValue(signedInAtom);
  return (
    <main className="wrap">
      <TopBar />
      <div className="page">
        <SitesError />
        <LiveTable />
        {signedIn && (
          <Boundary queryKeys={CENTRAL_KEYS} atoms={CENTRAL_ATOMS} box="card">
            <CentralCard />
          </Boundary>
        )}
      </div>
      <Tooltip controller={checkTip}>
        <TooltipContent<string>>{(s) => s.payload && <CheckTip k={s.payload} />}</TooltipContent>
      </Tooltip>
      <HoverCard controller={seenCard}>
        <HoverCardContent<string>>{(s) => s.payload && <SeenDetail id={s.payload} />}</HoverCardContent>
      </HoverCard>
      <Menu controller={rowMenu}>
        <MenuContent<string> align="end">{(s) => s.payload && <RowMenuItems id={s.payload} />}</MenuContent>
      </Menu>
      <SimulatePanel />
      <ToastRegion />
      <OverlayHost />
    </main>
  );
}

function TopBar() {
  return (
    <header className="topbar">
      <h1>
        <Mark />
        Fleetbeat
      </h1>
      <Crumbs />
      <Account />
    </header>
  );
}

function Account() {
  const state = useAtomValue(sessionStateAtom);
  if (state === "pending")
    return (
      <span className="muted actor">
        <span className="skeleton box-inline" role="status" aria-label="Loading" />
      </span>
    );
  const simulateButton = <Button onClick={() => asAdmin(() => void simulatePanel.open())}>Simulate</Button>;
  if (state === "out")
    return (
      <>
        {simulateButton}
        <span className="muted actor">watching read-only</span>
        <Button onClick={() => void signInDialog.open()}>Sign in</Button>
      </>
    );
  return (
    <>
      <ToolLinks />
      {simulateButton}
      <SignedInAs />
      <Button onClick={() => void signOut()}>Sign out</Button>
    </>
  );
}

function SignedInAs() {
  const actor = useAtomValue(actorAtom);
  return <span className="muted actor">signed in as {actor}</span>;
}

export function ToolLinks() {
  const links = useAtomValue(centralLinksAtom);
  return (
    <Menu>
      <MenuTrigger>Tools</MenuTrigger>
      <MenuContent className="toolmenu">
        {links.map((l) => (
          <MenuItem
            key={l.name}
            render={(props) => (
              <a {...props} href={l.url} target="_blank" rel="noreferrer">
                {l.name}
              </a>
            )}
          />
        ))}
      </MenuContent>
    </Menu>
  );
}

function SitesError() {
  const error = useAtomValue(sitesErrorAtom);
  return error && <p className="err">Could not load sites: {error}</p>;
}

function RowMenuItems({ id }: { id: string }) {
  const select = useSetAtom(selectSiteAtom);
  const showCommand = useSetAtom(showCommandAtom);
  const onRestart = () =>
    asAdmin(
      () =>
        void restart(id).then((cmd) => {
          if (cmd === null) return;
          select(id);
          showCommand(cmd);
        }),
    );
  return (
    <MenuItem destructive onSelect={onRestart}>
      Restart appserver
    </MenuItem>
  );
}
