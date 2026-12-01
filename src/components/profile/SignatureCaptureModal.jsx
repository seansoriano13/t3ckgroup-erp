import { FileInput } from "@/components/ui/FileInput";
import { useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { PenLine, UploadCloud, Eraser, Check } from "lucide-react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import Spinner from "@/components/ui/Spinner";
import TabGroup from "@/components/ui/TabGroup";
import { Button } from "@/components/ui/button";
import { signatureService } from "@/services/signatureService";
import { keyOutNearWhite } from "@/utils/signatureImage";

const CANVAS_WIDTH = 480;
const CANVAS_HEIGHT = 180;
// On a phone the dialog is a full-height sheet, so the drawing box is taller
// to give a finger room. Whatever the box, the saved PNG stays CANVAS_WIDTH x
// CANVAS_HEIGHT: a tall drawing is cut to its ink and fitted into that size.
const PHONE_CANVAS_HEIGHT = 420;
const isPhone = () => typeof window !== "undefined" && Boolean(window.matchMedia?.("(max-width: 767px)").matches);

/** The tall phone drawing cut to its ink and fitted (centred) into the usual size. */
function fitToStandardSize(source) {
  if (source.height === CANVAS_HEIGHT) return source;
  const { width, height } = source;
  const data = source.getContext("2d").getImageData(0, 0, width, height).data;
  let top = height, bottom = -1, left = width, right = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 0) {
        if (y < top) top = y;
        if (y > bottom) bottom = y;
        if (x < left) left = x;
        if (x > right) right = x;
      }
    }
  }
  const out = document.createElement("canvas");
  out.width = CANVAS_WIDTH;
  out.height = CANVAS_HEIGHT;
  if (bottom < 0) return out;
  const pad = 8;
  const w = right - left + 1;
  const h = bottom - top + 1;
  const scale = Math.min((CANVAS_WIDTH - pad * 2) / w, (CANVAS_HEIGHT - pad * 2) / h, 1);
  out.getContext("2d").drawImage(
    source, left, top, w, h,
    (CANVAS_WIDTH - w * scale) / 2, (CANVAS_HEIGHT - h * scale) / 2, w * scale, h * scale,
  );
  return out;
}

const INK_COLOR = "#1B1620"; // mauve-ink, matches the printed forms' typography token

/**
 * Draws freehand on a transparent canvas, or normalises an uploaded photo of
 * a written signature onto one — either way the result is a PNG with no
 * background, so it never prints a white box over a ruled line. The canvas
 * itself has no automated test: it needs a real Canvas implementation this
 * environment doesn't have. Its contract is that it emits a PNG blob, and
 * that blob's journey from there is what signatureService.test.js covers.
 *
 * `save` stores the PNG.
 */
export default function SignatureCaptureModal({ isOpen, onClose, employeeId, onSuccess, save = signatureService.saveSignature }) {
  const [activeTab, setActiveTab] = useState("draw");
  const [hasDrawn, setHasDrawn] = useState(false);
  const [uploadPreviewUrl, setUploadPreviewUrl] = useState(null);
  const [uploadCanvasReady, setUploadCanvasReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [drawHeight, setDrawHeight] = useState(CANVAS_HEIGHT);
  const drawCanvasRef = useRef(null);
  const uploadCanvasRef = useRef(null);
  const drawingRef = useRef(false);
  const fileInputRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return;
    setActiveTab("draw");
    setDrawHeight(isPhone() ? PHONE_CANVAS_HEIGHT : CANVAS_HEIGHT);
    setHasDrawn(false);
    setUploadPreviewUrl(null);
    setUploadCanvasReady(false);
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (uploadPreviewUrl) URL.revokeObjectURL(uploadPreviewUrl);
    };
  }, [uploadPreviewUrl]);

  const pointFromEvent = (canvas, e) => {
    const rect = canvas.getBoundingClientRect();
    const point = e.touches ? e.touches[0] : e;
    return {
      x: ((point.clientX - rect.left) / rect.width) * canvas.width,
      y: ((point.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const startStroke = (e) => {
    e.preventDefault();
    const canvas = drawCanvasRef.current;
    const ctx = canvas.getContext("2d");
    const { x, y } = pointFromEvent(canvas, e);
    drawingRef.current = true;
    ctx.beginPath();
    ctx.moveTo(x, y);
  };

  const continueStroke = (e) => {
    if (!drawingRef.current) return;
    e.preventDefault();
    const canvas = drawCanvasRef.current;
    const ctx = canvas.getContext("2d");
    const { x, y } = pointFromEvent(canvas, e);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = INK_COLOR;
    ctx.lineTo(x, y);
    ctx.stroke();
    setHasDrawn(true);
  };

  const endStroke = () => {
    drawingRef.current = false;
  };

  const clearDrawing = () => {
    const canvas = drawCanvasRef.current;
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    setHasDrawn(false);
  };

  const handleFileSelected = ([file]) => {

    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const canvas = uploadCanvasRef.current;
      const scale = Math.min(canvas.width / img.naturalWidth, canvas.height / img.naturalHeight, 1);
      const drawW = img.naturalWidth * scale;
      const drawH = img.naturalHeight * scale;
      const drawX = (canvas.width - drawW) / 2;
      const drawY = (canvas.height - drawH) / 2;

      const ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, drawX, drawY, drawW, drawH);

      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      imageData.data.set(keyOutNearWhite(imageData.data));
      ctx.putImageData(imageData, 0, 0);

      setUploadCanvasReady(true);
      if (uploadPreviewUrl) URL.revokeObjectURL(uploadPreviewUrl);
      setUploadPreviewUrl(objectUrl);
    };
    img.src = objectUrl;
  };

  const handleSave = async () => {
    const canvas = activeTab === "draw" ? fitToStandardSize(drawCanvasRef.current) : uploadCanvasRef.current;

    setSaving(true);
    try {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("Could not export the signature image.");

      const file = new File([blob], "signature.png", { type: "image/png" });
      const updated = await save(employeeId, file);
      toast.success("Signature saved.");
      onSuccess?.(updated);
      onClose();
    } catch (err) {
      toast.error(err.message || "Failed to save signature.");
    } finally {
      setSaving(false);
    }
  };

  const canSave = activeTab === "draw" ? hasDrawn : uploadCanvasReady;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Your Signature</DialogTitle>
        </DialogHeader>

        <div className="flex min-h-0 flex-col gap-4 max-md:flex-1">
          <TabGroup
            variant="pill"
            tabs={[
              { value: "draw", label: "Draw" },
              { value: "upload", label: "Upload a Photo" },
            ]}
            activeTab={activeTab}
            onChange={setActiveTab}
            size="sm"
          />

          {activeTab === "draw" && (
            <div className="flex flex-col gap-3 animate-in fade-in duration-300 max-md:flex-1">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
                  <PenLine size={13} /> Draw with your mouse or finger
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={clearDrawing}
                  disabled={!hasDrawn}
                  className="h-auto p-0 text-[11px] font-bold text-muted-foreground hover:text-foreground hover:bg-transparent disabled:opacity-40 flex items-center gap-1 cursor-pointer"
                >
                  <Eraser size={13} /> Clear
                </Button>
              </div>
              <div className="rounded-xl border-2 border-dashed border-border bg-[repeating-linear-gradient(45deg,var(--color-muted)_0,var(--color-muted)_10px,transparent_10px,transparent_20px)]">
                <canvas
                  ref={drawCanvasRef}
                  width={CANVAS_WIDTH}
                  height={drawHeight}
                  className="block w-full touch-none cursor-crosshair"
                  onMouseDown={startStroke}
                  onMouseMove={continueStroke}
                  onMouseUp={endStroke}
                  onMouseLeave={endStroke}
                  onTouchStart={startStroke}
                  onTouchMove={continueStroke}
                  onTouchEnd={endStroke}
                />
              </div>
            </div>
          )}

          {activeTab === "upload" && (
            <div className="space-y-3 animate-in fade-in duration-300">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">
                  A photo of your written signature
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => fileInputRef.current?.open()}
                  className="h-auto p-0 text-[11px] font-bold text-primary hover:opacity-80 hover:bg-transparent flex items-center gap-1 cursor-pointer"
                >
                  <UploadCloud size={13} /> Choose Photo
                </Button>
              </div>
              <div className="rounded-xl border-2 border-dashed border-border bg-[repeating-linear-gradient(45deg,var(--color-muted)_0,var(--color-muted)_10px,transparent_10px,transparent_20px)] flex items-center justify-center min-h-[180px]">
                {uploadCanvasReady ? (
                  <canvas ref={uploadCanvasRef} width={CANVAS_WIDTH} height={CANVAS_HEIGHT} className="w-full" />
                ) : (
                  <>
                    <canvas ref={uploadCanvasRef} width={CANVAS_WIDTH} height={CANVAS_HEIGHT} className="hidden" />
                    <p className="text-xs text-muted-foreground font-medium py-8">
                      No photo selected yet.
                    </p>
                  </>
                )}
              </div>
              <FileInput ref={fileInputRef} accept="image/*" onFiles={handleFileSelected} />
              {uploadCanvasReady && (
                <p className="text-[11px] font-semibold text-muted-foreground">
                  The background was removed automatically — check the ink still looks right.
                </p>
              )}
            </div>
          )}

        </div>

        <DialogFooter>
          <Button
            type="button"
            onClick={handleSave}
            disabled={!canSave || saving}
          >
            {saving ? <Spinner size="sm" /> : <Check size={16} />}
            {saving ? "Saving..." : "Save Signature"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
