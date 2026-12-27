import { Bookmark, Check, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Image } from "@/components/ui/image";

/** Tutorials as rows to press: the question, how long it takes, and a tick once it was watched to the end. */
export default function TutorialList({ tutorials, watched, saved, onOpen }) {
  return (
    <ul className="grid gap-x-6 gap-y-1 md:grid-cols-2">
      {tutorials.map((tutorial) => {
        const done = watched.has(tutorial.id);
        return (
          <li key={tutorial.id}>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpen(tutorial.id)}
              className="group/row h-auto w-full justify-start gap-3.5 rounded-xl p-2 text-left font-normal whitespace-normal hover:bg-muted/60"
            >
              <span
                className="relative block h-18 w-12 shrink-0 overflow-hidden rounded-lg"
                style={{ background: tutorial.bg }}
              >
                <Image
                  src={tutorial.cover}
                  alt=""
                  loading="lazy"
                  className="size-full object-cover object-top"
                />
                <span className="absolute inset-0 grid place-items-center bg-black/25">
                  <Play
                    className="size-4 fill-white text-white transition-transform group-hover/row:scale-115"
                    aria-hidden="true"
                  />
                </span>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-pretty text-foreground">
                  {tutorial.title}
                </span>
                <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                  {Math.round(tutorial.script.end)} seconds
                  {saved.has(tutorial.id) && (
                    <Bookmark
                      className="size-3 fill-current"
                      aria-label="Saved"
                    />
                  )}
                </span>
              </span>
              {done && (
                <span className="grid size-6 shrink-0 place-items-center rounded-full bg-green-3 text-green-11">
                  <Check
                    className="size-3.5"
                    strokeWidth={3}
                    aria-label="Watched"
                  />
                </span>
              )}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
