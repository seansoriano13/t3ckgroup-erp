import { useState } from "react";
import { WifiOff } from "lucide-react";
import EmptyState from "@/components/ui/EmptyState";
import { Button } from "@/components/ui/button";
import { useAuth } from "../context/AuthContext";

/**
 * Shown instead of the sign-in page when there is a session but the profile
 * could not be read: the database is slow or out of reach. The person is still
 * signed in, and the app keeps trying by itself in the background.
 */
export default function ConnectionProblem() {
  const { retryProfile, logout } = useAuth();
  const [trying, setTrying] = useState(false);

  const tryAgain = async () => {
    if (trying) return;
    setTrying(true);
    try {
      await retryProfile();
    } finally {
      setTrying(false);
    }
  };

  return (
    <div role="alert" className="flex min-h-svh items-center justify-center bg-mauve-2 p-6">
      <EmptyState
        icon={WifiOff}
        title="We can't reach the server right now"
        description="You are still signed in. The portal will keep trying by itself, or you can try again now."
        action={
          <div className="mt-2 flex gap-2">
            <Button onClick={tryAgain} disabled={trying}>
              {trying ? "Trying..." : "Try again"}
            </Button>
            <Button variant="outline" className="text-foreground" onClick={() => logout()}>
              Sign out
            </Button>
          </div>
        }
      />
    </div>
  );
}
