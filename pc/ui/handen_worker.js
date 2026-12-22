// Handherkenning in een aparte werker, zodat de interface vloeiend blijft. Alles blijft op de pc.
import { FilesetResolver, HandLandmarker } from "./mp/vision_bundle.js";
let herken = null;
onmessage = async (e) => {
  try {
    if (e.data.start) {
      const basis = new URL("./mp/", self.location.href).href;
      const w = await FilesetResolver.forVisionTasks(basis + "wasm", true);
      herken = await HandLandmarker.createFromOptions(w, { baseOptions: { modelAssetPath: basis + "hand_landmarker.task", delegate: "CPU" }, runningMode: "VIDEO", numHands: 2 });
      postMessage({ klaar: true });
    } else {
      const r = herken.detectForVideo(e.data.beeld, e.data.t);
      e.data.beeld.close();
      postMessage({ handen: r.landmarks, kant: r.handedness.map((h) => h[0]?.categoryName) });
    }
  } catch (f) { postMessage({ fout: String(f && f.message || f) }); }
};
