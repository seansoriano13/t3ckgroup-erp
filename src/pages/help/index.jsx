import { lazy, Suspense, useMemo, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { BookOpen, Search } from "lucide-react";
import ProtectedRoute from "../../components/ProtectedRoute.jsx";
import { modulesFor } from "@/components/help/modules";
import { searchTutorials } from "@/components/help/search";
import TutorialList from "@/components/help/TutorialList";
import { TUTORIALS } from "@/components/help/tutorials";
import { useReleaseReels } from "@/components/release-notes/reels/useReleaseReels";
import { Button } from "@/components/ui/button";
import EmptyState from "@/components/ui/EmptyState";
import { FilterSelect } from "@/components/ui/FilterDropdown";
import { Input } from "@/components/ui/input";
import PageShell from "@/components/ui/PageShell";
import SectionHeader from "@/components/ui/SectionHeader";
import { useAuth } from "@/context/AuthContext";

const ReelViewer = lazy(
  () => import("@/components/release-notes/reels/ReelViewer"),
);
const WrittenAnswers = lazy(() => import("@/components/help/WrittenAnswers"));

const ALL = "all";
const SAVED = "saved";

/** The parts a person sees, each with its tutorials, and all of those together. */
function useMyHelp() {
  const { user } = useAuth();
  return useMemo(() => {
    const modules = modulesFor(user)
      .map((module) => ({
        ...module,
        tutorials: TUTORIALS.filter((t) => t.module === module.id),
      }))
      .filter((m) => m.tutorials.length > 0);
    return { modules, mine: modules.flatMap((m) => m.tutorials) };
  }, [user]);
}

/**
 * Help: every "How do I…" as a video under a minute (docs/help-tutorials.md), for every employee.
 * `?module=` shows one part of the ERP, which the "?" beside a page's title links to, and `?watch=`
 * plays one, in the release reels' own viewer. The old written questions are one button away.
 */
export default function HelpPage() {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const [query, setQuery] = useState("");
  const { watched, saved } = useReleaseReels();
  const { modules, mine } = useMyHelp();

  const asked = params.get("module");
  const kept = mine.filter((t) => saved.has(t.id));
  const tab =
    asked === SAVED && kept.length > 0
      ? SAVED
      : (modules.find((m) => m.id === asked)?.id ?? ALL);
  const watching = mine.find((t) => t.id === params.get("watch"));

  /** Changes the address: a null takes that part out of it. */
  const go = (changes, options) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [key, value] of Object.entries(changes)) {
        if (value === null) next.delete(key);
        else next.set(key, value);
      }
      return next;
    }, options);
  const open = (id) =>
    go(
      { watch: id },
      { state: { reelFrom: { source: state?.from ?? "help" } } },
    );
  const step = (id) =>
    go({ watch: id, comment: null }, { replace: true, state });
  const close = () =>
    go({ watch: null, comment: null }, { replace: true, state: null });
  const answers = (on) =>
    go({ answers: on ? "1" : null }, { replace: true, state });

  const writtenButton = (
    <Button type="button" variant="outline" onClick={() => answers(true)}>
      <BookOpen size={15} /> Written answers
    </Button>
  );
  const searching = query.trim() !== "";
  const found = searching ? searchTutorials(mine, query) : [];
  const list = (tutorials) => (
    <TutorialList
      tutorials={tutorials}
      watched={watched}
      saved={saved}
      onOpen={open}
    />
  );

  return (
    <ProtectedRoute>
      <PageShell
        title="Help"
        description="Short videos that show you how, each under a minute."
        action={writtenButton}
        toolbar={
          <>
            <Input
              icon={Search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="What do you want to do?"
              aria-label="Search the videos"
              containerClassName="sm:w-80"
            />
            {!searching && (
              <div data-toolbar-no-stretch className="w-full sm:w-72">
                <FilterSelect
                  options={[
                    { value: ALL, label: "Every part of the ERP" },
                    ...(kept.length > 0
                      ? [{ value: SAVED, label: `Saved (${kept.length})` }]
                      : []),
                    ...modules.map(({ id, name, tutorials }) => ({
                      value: id,
                      label: `${name} (${tutorials.length})`,
                    })),
                  ]}
                  value={tab}
                  onChange={(value) =>
                    go(
                      { module: value === ALL ? null : value },
                      { replace: true },
                    )
                  }
                  label="Show"
                  allValue={ALL}
                  className="h-10"
                />
              </div>
            )}
          </>
        }
      >
        {searching && found.length === 0 && (
          <EmptyState
            icon={Search}
            title="No video for that yet"
            description="Try another word, or look in the written answers."
            action={writtenButton}
          />
        )}
        {found.length > 0 && list(found)}
        {!searching && tab === SAVED && list(kept)}
        {!searching && tab !== SAVED && (
          <div className="space-y-8">
            {modules
              .filter((m) => tab === ALL || m.id === tab)
              .map(({ id, name, tutorials }) => (
                <section key={id} aria-label={name} className="space-y-2">
                  <SectionHeader
                    title={name}
                    description={`${tutorials.filter((t) => watched.has(t.id)).length} of ${tutorials.length} watched`}
                  />
                  {list(tutorials)}
                </section>
              ))}
          </div>
        )}
        {watching && (
          <Suspense fallback={null}>
            <ReelViewer
              key={state?.reelFrom?.key}
              reels={mine.filter((t) => t.module === watching.module)}
              reelId={watching.id}
              from={state?.reelFrom}
              commentId={params.get("comment")}
              onReel={step}
              onClose={close}
            />
          </Suspense>
        )}
        {params.get("answers") && (
          <Suspense fallback={null}>
            <WrittenAnswers isOpen onClose={() => answers(false)} />
          </Suspense>
        )}
      </PageShell>
    </ProtectedRoute>
  );
}
