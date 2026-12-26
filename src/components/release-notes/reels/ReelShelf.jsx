import { Play } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Image } from "@/components/ui/image"
import SectionHeader from "@/components/ui/SectionHeader"

/** The reels of this release, as covers to press. One already watched to its end says so. */
export default function ReelShelf({ reels, watched, onOpen }) {
  if (reels.length === 0) return null
  return (
    <section aria-label="Watch what's new" className="min-w-0 space-y-3 pb-8">
      <SectionHeader title="Watch what's new" description="Each reel shows one change from start to finish, in under a minute." />
      <ul className="-mx-1 flex snap-x gap-3 overflow-x-auto px-1 pt-1 pb-3">
        {reels.map((reel) => (
          <li key={reel.id} className="w-40 shrink-0 snap-start sm:w-48">
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpen(reel.id)}
              aria-label={`Watch: ${reel.title}`}
              className="group relative block aspect-[9/16] h-auto w-full overflow-hidden rounded-2xl p-0 text-left whitespace-normal text-white hover:text-white"
              style={{ background: reel.bg }}
            >
              <Image
                src={reel.cover}
                alt=""
                className="absolute inset-0 size-full object-cover transition-transform duration-300 ease-out-expo group-hover:scale-[1.03]"
              />
              <span className="absolute top-2.5 left-2.5 rounded-full bg-black/70 px-2.5 py-0.5 text-xs font-semibold data-[new=true]:bg-white data-[new=true]:text-black" data-new={!watched.has(reel.id)}>
                {reel.draft ? "Draft" : watched.has(reel.id) ? "Watched" : "New"}
              </span>
              <span className="absolute inset-x-0 bottom-0 bg-linear-to-b from-transparent to-black/85 px-3 pt-16 pb-3">
                <span className="block text-sm leading-snug font-semibold text-pretty">{reel.title}</span>
                <span className="mt-1.5 flex items-center gap-1.5 text-xs font-medium">
                  <Play className="size-3 fill-current" aria-hidden="true" />
                  {Math.round(reel.script.end)} seconds
                </span>
              </span>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}
