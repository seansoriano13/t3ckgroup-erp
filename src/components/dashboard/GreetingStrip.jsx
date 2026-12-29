import { useEffect, useState } from "react";
import { Image } from "@/components/ui/image";
import { useAuth } from "../../context/AuthContext";
import { aiService } from "../../services/aiService";
import { formatDateWith } from "../../utils/formatDate.js";

const DEFAULT_QUOTE = "Begin each day with a Grateful Heart.";

/** The person's quote from their Profile, or one picked for them. */
function useQuote(user) {
  const [picked, setPicked] = useState(DEFAULT_QUOTE);
  const own = (user?.dashboardQuote || "").trim();
  const firstName = user?.name?.split(" ")[0] || "Team";

  useEffect(() => {
    if (own) return undefined;
    let alive = true;
    aiService
      .getRandomMotivationalQuote(firstName)
      .then((quote) => alive && setPicked(quote || DEFAULT_QUOTE))
      .catch(() => alive && setPicked(DEFAULT_QUOTE));
    return () => {
      alive = false;
    };
  }, [own, firstName]);

  return own ? own.slice(0, 72) : picked;
}

export default function GreetingStrip() {
  const { user } = useAuth();
  const quote = useQuote(user);
  const today = formatDateWith(new Date(), { weekday: "long", month: "long", day: "numeric" });

  return (
    // A laptop, or a phone held sideways, gets the shorter strip so the report starts higher.
    <div className="relative isolate flex min-h-24 items-end justify-between gap-6 overflow-hidden bg-black px-4 py-3 text-white md:min-h-32 md:px-6 md:py-4 laptop:min-h-24 laptop:py-3 md:[@media(max-height:500px)]:min-h-20 md:[@media(max-height:500px)]:py-2">
      <Image
        className="absolute inset-0 -z-20 size-full object-cover"
        src={user?.dashboardBannerUrl || "/leaf-background.jpg"}
        alt=""
      />
      {/* Dark behind the words, lighter above them so the photo still shows: white text stays readable
          (4.5:1) even on a pure white photo, under the greeting and the quote alike. */}
      <div
        aria-hidden
        className="absolute inset-0 -z-10"
        style={{ background: "linear-gradient(to top, rgb(0 0 0 / 0.65) 0%, rgb(0 0 0 / 0.56) 65%, rgb(0 0 0 / 0.2) 100%)" }}
      />
      <div className="min-w-0">
        <p className="truncate text-xl font-black leading-tight tracking-tight md:text-2xl">
          Hi {user?.name?.split(" ")[0] || "Team"}
        </p>
        <p className="text-xs font-medium text-white/90 md:text-sm">{today}</p>
      </div>
      <p className="hidden max-w-sm text-balance text-right text-sm font-medium text-white md:block">{quote}</p>
    </div>
  );
}
