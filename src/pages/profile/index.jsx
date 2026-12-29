import { FileInput } from "@/components/ui/FileInput";
import { Image } from "@/components/ui/image";
import {
  Mail,
  Building2,
  Briefcase,
  Hash,
  ShieldCheck,
  UploadCloud,
  Sparkles,
  Save,
  PenLine,
} from "lucide-react";
import Spinner from "@/components/ui/Spinner";
import { Button } from "@/components/ui/button";
import { useAuth } from "../../context/AuthContext";
import { useUnsavedGuard } from "@/hooks/useUnsavedGuard";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { storageService } from "../../services/storageService";
import { employeeService } from "../../services/employeeService";
import { signatureService } from "../../services/signatureService";
import { passwordService } from "../../services/passwordService";
import { useProfileStats } from "./useProfileStats";
import { aiService } from "../../services/aiService";
import ImageCropModal from "../../components/ImageCropModal";
import SignatureCaptureModal from "../../components/profile/SignatureCaptureModal";
import PageShell from "../../components/ui/PageShell";
import DontShowMe from "../../components/whos-in/DontShowMe.jsx";
import { Input } from "@/components/ui/input";

import { Textarea } from "@/components/ui/textarea";
import { useIsPhone } from "@/hooks/useScreenBand";
import { clipText } from "../../utils/clipText";
import { getPermissionContext } from "../../utils/permissions";
const UNSPLASH_BANNER_POOL = [
  "https://images.unsplash.com/photo-1469474968028-56623f02e42e?auto=format&fit=crop&w=1600&q=80",
  "https://images.unsplash.com/photo-1441974231531-c6227db76b6e?auto=format&fit=crop&w=1600&q=80",
  "https://images.unsplash.com/photo-1506744038136-46273834b3fb?auto=format&fit=crop&w=1600&q=80",
  "https://images.unsplash.com/photo-1501785888041-af3ef285b470?auto=format&fit=crop&w=1600&q=80",
  "https://images.unsplash.com/photo-1470770841072-f978cf4d019e?auto=format&fit=crop&w=1600&q=80",
  "https://images.unsplash.com/photo-1518173946687-a4c8892bbd9f?auto=format&fit=crop&w=1600&q=80",
];

export default function ProfilePage() {
  const { user, updateUserPreferences } = useAuth();
  const access = getPermissionContext(user);
  const avatarInputRef = useRef(null);
  const bannerInputRef = useRef(null);

  const isHttpUrl = (value) => /^https?:\/\//i.test(value || "");
  const isHttpsUrl = (value) => /^https:\/\//i.test(value || "");

  const [customQuote, setCustomQuote] = useState(() => user?.dashboardQuote || "");
  const [prevDashboardQuote, setPrevDashboardQuote] = useState(
    user?.dashboardQuote,
  );
  if (user?.dashboardQuote !== prevDashboardQuote) {
    setPrevDashboardQuote(user?.dashboardQuote);
    setCustomQuote(user?.dashboardQuote || "");
  }

  const [avatarFile, setAvatarFile] = useState(null);
  const [bannerFile, setBannerFile] = useState(null);
  const [isSendingPasswordReset, setIsSendingPasswordReset] = useState(false);

  // Changing a password — whether this is the first time or the tenth —
  // always goes through the provider's email verification flow. There is no
  // inline "type your new password" form: this only asks for a reset email.
  const handleChangePassword = async () => {
    if (!user?.email) return;
    setIsSendingPasswordReset(true);
    try {
      await passwordService.requestPasswordReset(user.email);
      toast.success("Check your email for a link to set a new password.");
    } catch (error) {
      console.error("Password reset request failed:", error);
      toast.error(error.message || "Could not send reset email.");
    } finally {
      setIsSendingPasswordReset(false);
    }
  };

  const [bannerUrlInput, setBannerUrlInput] = useState(() =>
    isHttpUrl(user?.dashboardBannerPath) ? user.dashboardBannerPath : "",
  );
  const [prevDashboardBannerPath, setPrevDashboardBannerPath] = useState(
    user?.dashboardBannerPath,
  );
  if (user?.dashboardBannerPath !== prevDashboardBannerPath) {
    setPrevDashboardBannerPath(user?.dashboardBannerPath);
    setBannerUrlInput(
      isHttpUrl(user?.dashboardBannerPath) ? user.dashboardBannerPath : "",
    );
  }

  const [removeAvatar, setRemoveAvatar] = useState(false);
  const [removeBanner, setRemoveBanner] = useState(false);
  const [removeQuote, setRemoveQuote] = useState(false);
  // Crop modal
  const [cropModalOpen, setCropModalOpen] = useState(false);
  const [pendingAvatarFile, setPendingAvatarFile] = useState(null);

  // Signature
  const [signatureModalOpen, setSignatureModalOpen] = useState(false);
  const { data: signatureUrl, isLoading: isSignatureLoading } = useQuery({
    queryKey: ["signatureUrl", user?.signaturePath],
    queryFn: () => signatureService.getSignatureUrl(user.signaturePath),
    enabled: !!user?.signaturePath,
  });

  const avatarFileObjectUrl = useMemo(() => {
    if (!avatarFile) return null;
    return URL.createObjectURL(avatarFile);
  }, [avatarFile]);

  useEffect(() => {
    if (avatarFileObjectUrl) {
      return () => URL.revokeObjectURL(avatarFileObjectUrl);
    }
  }, [avatarFileObjectUrl]);

  const avatarPreviewUrl = avatarFileObjectUrl
    ? avatarFileObjectUrl
    : removeAvatar
      ? "/default-avatar.png"
      : user?.picture || "/default-avatar.png";

  const bannerFileObjectUrl = useMemo(() => {
    if (!bannerFile) return null;
    return URL.createObjectURL(bannerFile);
  }, [bannerFile]);

  useEffect(() => {
    if (bannerFileObjectUrl) {
      return () => URL.revokeObjectURL(bannerFileObjectUrl);
    }
  }, [bannerFileObjectUrl]);

  const bannerPreviewUrl = bannerFileObjectUrl
    ? bannerFileObjectUrl
    : removeBanner
      ? "/leaf-background.jpg"
      : (bannerUrlInput || "").trim()
        ? bannerUrlInput.trim()
        : user?.dashboardBannerUrl || "/leaf-background.jpg";

  const { stats, isStatsLoading, isStatsError } = useProfileStats(user);

  const generateQuoteMutation = useMutation({
    mutationFn: async () => {
      return aiService.getRandomMotivationalQuote(
        user?.name?.split(" ")?.[0] || "Team",
      );
    },
    onSuccess: (quote) => {
      setCustomQuote(quote);
      setRemoveQuote(false);
      toast.success("Picked a random motivational quote.");
    },
    onError: () => {
      toast.error("Could not generate quote right now.");
    },
  });

  const savePreferencesMutation = useMutation({
    mutationFn: async () => {
      if (!user?.id) throw new Error("Missing user session.");

      let avatarPath = removeAvatar ? null : user?.avatarPath || null;
      let dashboardBannerPath = removeBanner
        ? null
        : user?.dashboardBannerPath || null;

      if (avatarFile) {
        avatarPath = await storageService.uploadProfileImage(
          user.id,
          "avatar",
          avatarFile,
        );
      }
      if (bannerFile) {
        dashboardBannerPath = await storageService.uploadProfileImage(
          user.id,
          "banner",
          bannerFile,
        );
      } else if ((bannerUrlInput || "").trim()) {
        dashboardBannerPath = bannerUrlInput.trim();
      }

      const dashboardQuote = removeQuote
        ? ""
        : clipText(customQuote.trim(), 100);

      const updated = await employeeService.updateSelfPreferences(user.id, {
        avatarPath,
        dashboardBannerPath,
        dashboardQuote: dashboardQuote || null,
      });

      const [picture, dashboardBannerUrl] = await Promise.all([
        updated.avatar_path
          ? isHttpUrl(updated.avatar_path)
            ? updated.avatar_path
            : storageService.getSignedUrl(updated.avatar_path)
          : null,
        updated.dashboard_banner_path
          ? isHttpUrl(updated.dashboard_banner_path)
            ? updated.dashboard_banner_path
            : storageService.getSignedUrl(updated.dashboard_banner_path)
          : null,
      ]);

      return {
        avatarPath: updated.avatar_path || null,
        dashboardBannerPath: updated.dashboard_banner_path || null,
        dashboardQuote: updated.dashboard_quote || "",
        picture: picture || user?.picture || "",
        dashboardBannerUrl: dashboardBannerUrl || null,
      };
    },
    onSuccess: (nextUserValues) => {
      updateUserPreferences(nextUserValues);
      setAvatarFile(null);
      setBannerFile(null);
      setRemoveAvatar(false);
      setRemoveBanner(false);
      setRemoveQuote(false);
      setBannerUrlInput(
        isHttpUrl(nextUserValues.dashboardBannerPath)
          ? nextUserValues.dashboardBannerPath
          : "",
      );
      toast.success("Dashboard preferences saved.");
    },
    onError: (error) => {
      toast.error(error?.message || "Failed to save preferences.");
    },
  });

  const isSaving = savePreferencesMutation.isPending;
  const quoteLength = customQuote.trim().length;
  const hasBannerUrl = (bannerUrlInput || "").trim().length > 0;
  const isUsingDefaultBanner =
    removeBanner ||
    (!bannerFile && !hasBannerUrl && !user?.dashboardBannerPath);
  const isUsingDefaultAvatar =
    removeAvatar || (!avatarFile && !user?.avatarPath);
  const isUsingDefaultQuote = removeQuote || quoteLength === 0;

  const initialQuote = (user?.dashboardQuote || "").trim();
  const initialBannerUrl = (
    isHttpUrl(user?.dashboardBannerPath) ? user.dashboardBannerPath : ""
  ).trim();

  // A typed banner address must be https:// (the server refuses anything else).
  const bannerUrlInvalid =
    hasBannerUrl && !isHttpsUrl(bannerUrlInput.trim());

  const hasChanges =
    !!avatarFile ||
    !!bannerFile ||
    removeAvatar ||
    removeBanner ||
    removeQuote ||
    customQuote.trim() !== initialQuote ||
    bannerUrlInput.trim() !== initialBannerUrl;

  useUnsavedGuard(hasChanges && !isSaving);

  // Phones: Save sits in the header only until there is something to save,
  // then it sticks to the bottom of the screen beside the fields it saves.
  const phone = useIsPhone();
  const saveButton = (
    <Button
      type="button"
      onClick={() => savePreferencesMutation.mutate()}
      disabled={isSaving || !hasChanges || bannerUrlInvalid}
      className={phone ? "w-full" : undefined}
    >
      {isSaving ? <Spinner size="sm" /> : <Save size={16} />}
      Save settings
    </Button>
  );

  return (
    <PageShell
      frame="narrow"
      title="My Profile"
      description="Your details, signature and appearance."
      action={!phone && hasChanges ? saveButton : undefined}
    >

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* LEFT COLUMN: The ID Card */}
        <div className="lg:col-span-1 h-full">
          <div className="bg-card border border-border rounded-xl p-4 flex flex-col gap-3 items-center text-center shadow-sm h-full justify-start">
            <div className="relative">
              <Image
                src={user?.picture || "/default-avatar.png"}
                alt="Profile"
                className="size-[72px] md:size-24 rounded-full border border-border shadow-sm mb-3 object-cover"
                referrerPolicy="no-referrer"
              />
              {/* Role Badges floating on the avatar */}
              {(access.isHead || access.isHr) && (
                <div className="flex gap-2 mb-1">
                  {access.isHead && (
                    <span className="bg-transparent text-amber-11 border border-amber-6 text-label font-black px-2.5 py-0.5 rounded-full uppercase tracking-widest">
                      Head
                    </span>
                  )}
                  {access.isHr && (
                    <span className="bg-transparent text-violet-11 border border-violet-6 text-label font-black px-2.5 py-0.5 rounded-full uppercase tracking-widest">
                      HR
                    </span>
                  )}
                </div>
              )}
            </div>

            <div>
              <h2 className="text-xl font-black text-foreground">
                {user?.name || "—"}
              </h2>
              <p className="text-muted-foreground text-sm mt-1 flex items-center gap-2 justify-center">
                <Mail size={13} className="shrink-0" /> <span className="break-all">{user?.email || "—"}</span>
              </p>
              <Button
                type="button"
                variant="link"
                onClick={handleChangePassword}
                disabled={isSendingPasswordReset}
                className="mt-3 h-auto min-h-6 p-0 text-xs font-bold text-foreground disabled:opacity-60"
              >
                {isSendingPasswordReset ? "Sending…" : "Change Password"}
              </Button>
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: Details & Stats */}
        <div className="lg:col-span-2 space-y-6 flex flex-col">
          {/* Department Info */}
          <div className="bg-card border border-border rounded-xl p-4 shadow-sm flex-1">
            <h3 className="text-base font-semibold text-foreground mb-5 border-b border-border pb-3">
              Organizational details
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
              <div className="flex gap-4 items-start">
                <div className="w-10 h-10 bg-muted/50 border border-border rounded-xl flex items-center justify-center text-foreground">
                  <Building2 size={20} />
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">
                    Department
                  </p>
                  <p className="text-foreground font-black mt-0.5 text-sm">
                    {user?.department || "Unassigned"}
                  </p>
                </div>
              </div>

              <div className="flex gap-4 items-start">
                <div className="w-10 h-10 bg-muted/50 border border-border rounded-xl flex items-center justify-center text-foreground">
                  <Briefcase size={20} />
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">
                    Sub-Department
                  </p>
                  <p className="text-foreground font-black mt-0.5 text-sm">
                    {user?.subDepartment || "N/A"}
                  </p>
                </div>
              </div>

              {access.isSuperAdmin && (
              <div className="flex gap-4 items-start sm:col-span-2 border-t border-border pt-4 mt-2">
                <div className="w-10 h-10 shrink-0 bg-muted/50 border border-border rounded-xl flex items-center justify-center text-foreground">
                  <ShieldCheck size={20} />
                </div>
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">
                    System ID
                  </p>
                  {/* The whole ID, wrapping on a phone, instead of cut off at 12rem with room to spare. */}
                  <p className="mt-1 font-mono text-xs break-all text-foreground" title={user?.id}>
                    {user?.id}
                  </p>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="mt-1 h-auto p-0 text-xs"
                    onClick={() => {
                      navigator.clipboard?.writeText(user?.id || "");
                      toast.success("ID copied.");
                    }}
                  >
                    Copy ID
                  </Button>
                </div>
              </div>
              )}
            </div>
          </div>

          {/* Signature */}
          <div className="bg-card border border-border rounded-xl p-4 shadow-sm">
            <div className="flex items-center justify-between border-b border-border pb-3 mb-5">
              <h3 className="text-base font-semibold text-foreground">
                Signature
              </h3>
              <Button
                type="button"
                variant="outline"
                onClick={() => setSignatureModalOpen(true)}
                size="sm"
                className="gap-1.5"
              >
                <PenLine size={14} /> {user?.signaturePath ? "Replace" : "Add Signature"}
              </Button>
            </div>
            <div className="rounded-xl border-2 border-dashed border-border bg-[repeating-linear-gradient(45deg,var(--color-muted)_0,var(--color-muted)_10px,transparent_10px,transparent_20px)] min-h-[100px] flex items-center justify-center">
              {isSignatureLoading ? (
                <Spinner size="sm" />
              ) : signatureUrl ? (
                <Image src={signatureUrl} alt="Your signature" className="max-h-24 max-w-[80%] object-contain" />
              ) : (
                <p className="text-xs text-muted-foreground font-medium">No signature on file yet.</p>
              )}
            </div>
          </div>

          {/* Live Dynamic Stats */}
          {!access.isSuperAdmin && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="bg-card border border-border rounded-xl p-4 shadow-sm flex items-center gap-4">
                <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-violet-2 border border-mauve-3 text-violet-9">
                  <Hash size={20} />
                </div>
                <div>
                  <div className="text-2xl font-black text-foreground">
                    {isStatsLoading ? <Spinner size="sm" /> : isStatsError ? "—" : stats?.primary}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {stats?.primaryLabel || "Metrics"}
                  </p>
                </div>
              </div>
              <div className="bg-card border border-border rounded-xl p-4 shadow-sm flex items-center gap-4">
                <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-green-2 border border-green-3 text-green-9">
                  <ShieldCheck size={20} />
                </div>
                <div>
                  <div className="text-2xl font-black text-green-10">
                    {isStatsLoading ? <Spinner size="sm" /> : isStatsError ? "—" : stats?.secondary}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {stats?.secondaryLabel || "Completed"}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="lg:col-span-3 bg-card border border-border rounded-xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-foreground">Who&apos;s in now</h3>
            <p className="text-xs text-muted-foreground mt-1">
              Shows who has the ERP open. It isn&apos;t attendance. Your choice is kept on this device.
            </p>
          </div>
          <DontShowMe />
        </div>

        <div className="lg:col-span-3 bg-card border border-border rounded-xl p-4 shadow-sm space-y-5">
          <div className="flex items-start justify-between gap-3 border-b border-border pb-4">
            <div>
              <h3 className="text-base font-semibold text-foreground">
                Dashboard personalization
              </h3>
              <p className="text-xs text-muted-foreground mt-1">
                Banner, quote, and avatar apply across all dashboard views.
              </p>
            </div>
          </div>

          <div>
            <div className="space-y-3">
              <h3 className="text-sm font-semibold text-foreground">
                Live preview
              </h3>
              <div className="relative rounded-lg overflow-hidden h-28 border border-border">
                <Image
                  src={bannerPreviewUrl || "/leaf-background.jpg"}
                  alt="Banner preview"
                  className="absolute inset-0 w-full h-full object-cover"
                />
                <div className="absolute inset-0 bg-black/35" />
                <div className="absolute left-3 right-3 bottom-2 flex items-center justify-between gap-2">
                  <p className="text-[11px] text-primary-foreground/90 font-semibold">
                    Dashboard banner preview
                  </p>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-black/50 text-primary-foreground/90 border border-white/20">
                    {isUsingDefaultBanner ? "Default" : "Custom"}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 border-t border-border pt-5 md:grid-cols-2 md:gap-0 md:divide-x md:divide-border md:[&>*:first-child]:pr-5 md:[&>*:last-child]:pl-5 max-md:[&>*:last-child]:border-t max-md:[&>*:last-child]:border-border max-md:[&>*:last-child]:pt-5">
            <div className="min-w-0 space-y-4">
              <div className="flex flex-col gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">
                    Profile photo
                  </h3>
                  <p className="text-[11px] text-muted-foreground mt-0.5 truncate max-w-[150px]">
                    {avatarFile ? avatarFile.name : "Custom avatar or default"}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => avatarInputRef.current?.open()}
                    size="sm"
                    className="gap-1.5"
                  >
                    <UploadCloud size={14} /> Upload
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setAvatarFile(null);
                      setRemoveAvatar(true);
                    }}
                    disabled={isUsingDefaultAvatar}
                    size="sm"
                  >
                    Reset
                  </Button>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <Image
                  src={avatarPreviewUrl || "/default-avatar.png"}
                  alt="Avatar preview"
                  className="w-10 h-10 rounded-full object-cover border border-border shadow-sm"
                />
                <span className="text-xs text-muted-foreground font-medium">
                  Profile photo preview (
                  {isUsingDefaultAvatar ? "Default" : "Custom"})
                </span>
              </div>
              <FileInput
                ref={avatarInputRef}
                accept="image/*"
                onFiles={([selected]) => {
                  setPendingAvatarFile(selected);
                  setCropModalOpen(true);
                  setRemoveAvatar(false);
                }}
              />
            </div>

            <div className="min-w-0 space-y-4">
              <div className="flex flex-col gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">
                    Dashboard banner
                  </h3>
                  <p className="text-[11px] text-muted-foreground mt-0.5 truncate max-w-[150px]">
                    {bannerFile ? bannerFile.name : "URL, upload, or random"}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => bannerInputRef.current?.open()}
                    size="sm"
                    className="gap-1.5"
                  >
                    <UploadCloud size={14} /> Upload
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      const randomBanner =
                        UNSPLASH_BANNER_POOL[
                          Math.floor(
                            Math.random() * UNSPLASH_BANNER_POOL.length,
                          )
                        ];
                      setBannerUrlInput(randomBanner);
                      setBannerFile(null);
                      setRemoveBanner(false);
                    }}
                    size="sm"
                    className="gap-1.5"
                  >
                    Random
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setBannerFile(null);
                      setBannerUrlInput("");
                      setRemoveBanner(true);
                    }}
                    disabled={isUsingDefaultBanner}
                    size="sm"
                  >
                    Reset
                  </Button>
                </div>
              </div>
              <FileInput
                ref={bannerInputRef}
                accept="image/*"
                onCancel={() => {
                  setBannerFile(null);
                  setBannerUrlInput("");
                  setRemoveBanner(false);
                }}
                onFiles={([selected]) => {
                  setBannerFile(selected);
                  setBannerUrlInput("");
                  setRemoveBanner(false);
                }}
              />
              <Input
                type="url"
                aria-label="Banner image URL"
                value={bannerUrlInput}
                onChange={(e) => {
                  setBannerUrlInput(e.target.value);
                  setBannerFile(null);
                  setRemoveBanner(false);
                }}
                containerClassName="w-full"
                placeholder="Paste Unsplash image URL"
                aria-invalid={bannerUrlInvalid || undefined}
              />
              {bannerUrlInvalid && (
                <p role="alert" className="text-xs text-destructive">
                  Enter a web address that starts with https://
                </p>
              )}
            </div>
          </div>

          <div className="space-y-3 border-t border-border pt-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  Motivational quote
                </h3>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Set a daily reminder for yourself.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => generateQuoteMutation.mutate()}
                  disabled={generateQuoteMutation.isPending}
                  size="sm"
                    className="gap-1.5"
                >
                  {generateQuoteMutation.isPending ? (
                    <Spinner size="sm" />
                  ) : (
                    <Sparkles size={14} />
                  )}
                  Random
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setCustomQuote("");
                    setRemoveQuote(true);
                  }}
                  disabled={isUsingDefaultQuote}
                  size="sm"
                >
                  Reset
                </Button>
              </div>
            </div>
            <Textarea
              aria-label="Custom quote"
              value={customQuote}
              maxLength={100}
              onChange={(e) => {
                setCustomQuote(e.target.value);
                setRemoveQuote(false);
              }}
              className="min-h-[70px] resize-none p-4 text-sm md:text-sm"
              placeholder="A short line for your Dashboard (up to 100 characters)"
            />
            <p className="text-right text-[11px] font-semibold text-muted-foreground">
              {quoteLength}/100
            </p>
          </div>
        </div>
      </div>
      <ImageCropModal
        file={pendingAvatarFile}
        isOpen={cropModalOpen}
        onConfirm={(croppedFile) => {
          setAvatarFile(croppedFile);
          setPendingAvatarFile(null);
          setCropModalOpen(false);
        }}
        onCancel={() => {
          setPendingAvatarFile(null);
          setCropModalOpen(false);
        }}
      />
      <SignatureCaptureModal
        isOpen={signatureModalOpen}
        onClose={() => setSignatureModalOpen(false)}
        employeeId={user?.id}
        onSuccess={(updated) => updateUserPreferences({ signaturePath: updated.signature_path })}
      />
      {/* While the phone Save bar shows, room at the end of the page so it never covers the last field. */}
      {phone && hasChanges && <div aria-hidden="true" className="h-20" data-testid="profile-save-bar-spacer" />}
      {phone && hasChanges && (
        <div className="fixed inset-x-0 bottom-0 z-bar border-t border-border bg-card p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-lg">
          {saveButton}
        </div>
      )}
    </PageShell>
  );
}
