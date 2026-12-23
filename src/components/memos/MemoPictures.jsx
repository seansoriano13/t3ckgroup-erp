import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import QueryError from "@/components/ui/QueryError";
import { Image } from "@/components/ui/image";
import { cn } from "@/lib/utils";
import { memoService } from "@/services/memoService";

/**
 * A Memo's pictures, full width and in order, under its document or on their own. `onReady` is called once every
 * picture shows, so the window around them knows the reader could see them all.
 */
export default function MemoPictures({ pictures, onReady }) {
  const links = useQuery({
    queryKey: ["memoPictures", pictures.map((p) => p.path)],
    queryFn: () => memoService.pictureLinks(pictures),
    // The links last minutes: kept while the Memo is open, asked for again the next time.
    staleTime: Infinity,
    gcTime: 0,
  });
  const [shown, setShown] = useState([]);
  const [failed, setFailed] = useState(false);
  const ready = shown.length === pictures.length;

  const tell = useRef(onReady);
  useEffect(() => {
    tell.current = onReady;
  });
  useEffect(() => {
    if (ready) tell.current?.();
  }, [ready]);

  if (links.isError || failed || links.data?.some((p) => !p.url)) {
    return (
      <QueryError
        title="The pictures could not be loaded."
        onRetry={() => {
          setShown([]);
          setFailed(false);
          links.refetch();
        }}
      />
    );
  }

  return pictures.map((picture, i) => {
    const url = links.data?.[i]?.url;
    const loaded = shown.includes(picture.path);
    return (
      <div
        key={picture.path}
        className={cn("w-full bg-white shadow-sm ring-1 ring-black/10", !loaded && "aspect-[4/3] animate-pulse")}
      >
        {url && (
          <Image
            src={url}
            alt={`Picture ${i + 1} of ${pictures.length}: ${picture.name}`}
            className={cn("mx-auto block h-auto max-w-full", !loaded && "invisible")}
            onLoad={() => setShown((cur) => (cur.includes(picture.path) ? cur : [...cur, picture.path]))}
            onError={() => setFailed(true)}
          />
        )}
      </div>
    );
  });
}
