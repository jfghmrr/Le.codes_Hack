You are a senior computer-vision research analyst. Use web search extensively and rely on primary sources: papers (arXiv, CVF, OpenReview), official GitHub repositories, model cards, LICENSE files, vendor documentation, national standards. Produce ONE well-structured PDF report, attached as a downloadable file named `MoveLogic_CV_Research.pdf`. An engineering AI agent will use it to improve a production pipeline within the next 24–36 hours, so correctness, licences and citations matter more than length. Never invent numbers: if a source does not report something, write "not reported"; mark anything you could not verify as "not verified".

## Context: the product

MoveLogic is a mobile app (LeCodes SDK + TypeScript; hackathon deadline 29 Nov 2026, 19:59 Moscow time) that turns 1–8 ordinary phone photos of one real room into an editable 2D/3D plan with furniture in metres, then computes how to physically move the furniture to a new layout. Users are ordinary people in Russia with ordinary phones; LiDAR is not assumed.

Current pipeline (Python 3.12, PyTorch, OpenCV, CPU inference):
1. RF-DETR Seg Nano (COCO-pretrained, Apache-2.0) → instance masks for chair, couch, bed, dining table.
2. Depth Anything V2 Metric Indoor Small (Hypersim-trained, Apache-2.0) → per-pixel metric depth estimate (planar Z; trained at about 60° horizontal FOV, f = 886.81 px at 1024×768).
3. Intrinsics from EXIF FocalLengthIn35mmFilm (f_px = f35 · diag_px / 43.27), otherwise an assumed 26 mm equivalent.
4. Floor plane by RANSAC on normals; Manhattan wall directions from horizontal normals; each object's footprint and height from its masked 3D points; hidden extents completed from category size priors.
5. Multi-photo registration: SIFT matches lifted to 3D with depth, 2-point RANSAC similarity (rotation about vertical + floor translation + scale) between per-photo floor frames; objects fused across photos with Hungarian assignment.
6. Output: room rectangle + objects, each with a status (estimated / partial / prior) and uncertainty; the user can type one real length (e.g. a wall) to rescale everything.

Measured so far: on synthetic rooms with ground-truth masks and depth corrupted by a ±10 % per-photo scale bias and a 3 % smooth warp, 98 % of photos register, furniture footprint error is 7.9 cm median and room-size error 15 cm median (48 cm p90). On real photos segmentation works for the 4 COCO classes; real metric accuracy is not measured yet. Expected dominant real-world errors: monocular depth scale (10–20 % or more), missing furniture classes (wardrobe, cabinet, chest of drawers, desk, shelves, nightstand; armchair vs chair), occlusion, low-texture walls breaking registration, unknown camera intrinsics.

Constraints:
- Commercial product: code AND weights must allow commercial use. CC BY-NC, research-only or "non-commercial" checkpoints are excluded from production; list them only as reference.
- Production server: x86 Intel Xeon, about 48 cores, 60 GB RAM, no GPU confirmed. Budget: a whole scan of 6 photos in ≤ ~60 s on CPU.
- Training/fine-tuning is possible on Kaggle (2× T4, about 30 GPU-hours) with licence-clean data only. Private user photos must never be uploaded to third-party services.
- Phone side (LeCodes SDK): the normal camera returns only a JPEG (no intrinsics, pose or depth; whether EXIF survives is unknown). An AR mode exists with world tracking: horizontal and vertical plane detection (metric extents and polygons), hit tests returning metric poses, the camera pose every frame, and captureFrame() returning the camera image as a JPEG. There is no raw depth, no LiDAR mesh and no documented intrinsics.

## Research questions

Answer each one. Prioritise by expected accuracy gain per hour of engineering work, and separate "integrable within one day" from "longer term".

A. Absolute scale without depth sensors. Methods and evidence for recovering metric scale from phone photos: camera-height priors (how people hold phones; variance), ceiling-height priors (typical Russian apartments; cite norms or statistics), standard interior door sizes in Russia (GOST 475-2016 and related: leaf heights 2000/2100 mm, widths), standard furniture heights (dining/desk table 72–76 cm, chair seat, sofa seat, bed), socket and switch mounting heights, other common reference objects. How to fuse several cues robustly with uncertainty (e.g. Bayesian or median-of-ratios), and published accuracy of such approaches.

B. Better metric depth from a single phone photo. Compare current candidates with exact licences of code and weights and their indoor accuracy (NYUv2, iBims-1, ScanNet, ETH3D; AbsRel, δ1): Depth Anything V2 (Small vs Base/Large licences), Depth Anything 3 (if released, check), Apple Depth Pro, Metric3D v2 (canonical-camera focal handling), UniDepth v1/v2 (predicts intrinsics), MoGe/MoGe-2, ZoeDepth, Marigold-based metric variants, PromptDA. Which handle unknown focal length or estimate intrinsics, which run on CPU and how fast, and a concrete FOV/focal correction for a model trained at ~60° HFOV applied to ~70–75° phone photos.

C. Few-view (3–8 photos) multi-view geometry indoors. Classical SfM (COLMAP/pycolmap, GLOMAP, hloc) vs learned matchers and features (SIFT, ALIKED, DISK, SuperPoint — check its licence, LightGlue, LoFTR, RoMa) vs feed-forward reconstruction (DUSt3R, MASt3R, VGGT including the VGGT-1B-Commercial terms, Fast3R, Spann3R, CUT3R, π3, MapAnything). For each: licence of code and weights, CPU feasibility, accuracy with few views and low-texture walls, scale handling. Recommend the best commercial-safe option for our CPU budget, and how to combine it with our metric depth.

D. Room layout from perspective photos. Floor/wall/ceiling planes and the room polygon from 1–8 perspective (not panoramic) photos with furniture occluding walls: Manhattan-frame and vanishing-point methods, plane detection from depth, wall–floor boundary from semantic segmentation (which licence-clean models segment wall/floor/ceiling/door/window, e.g. SegFormer or Mask2Former on ADE20K — check dataset and weight terms), door and window detection. Handling of open plans and non-rectangular rooms.

E. Furniture recognition beyond COCO and 3D extents. Licence-clean data with instance masks for wardrobe, cabinet, chest of drawers, desk, bookcase/shelf, nightstand, armchair, TV stand: LVIS (annotation vs image licences), Open Images V7 (exactly which furniture classes have instance masks and how many), ADE20K, Objects365 (licence?), others. A concrete fine-tuning recipe for RF-DETR Seg Nano/Small (data volume, epochs, expected gain, time on 2× T4). Open-vocabulary alternatives (Grounding DINO + SAM 2, OWLv2, Florence-2, YOLO-World/YOLOE — check AGPL/GPL) with CPU latency. Monocular 3D boxes and amodal extent of partly hidden furniture (Cube R-CNN/Omni3D and newer, with licences). Sources of real furniture size statistics usable as priors (e.g. IKEA dimensions, 3D-FUTURE — check terms).

F. AR-assisted metric capture with planes and hit tests only. Reported accuracy of ARKit/ARCore plane detection, hit tests and tracking drift for room-scale measurement. Validate this design: during an AR capture, run a grid of hit tests against the floor plane, fit the screen-to-floor homography, then place furniture by intersecting each mask's floor-contact pixels with the floor; measure walls from vertical planes. Best practices from RoomPlan, magicplan, Polycam, IKEA Kreativ, Canvas.

G. Evaluation data and protocol. Datasets with metric ground truth usable for internal evaluation by a commercial team: ARKitScenes (exact licence terms), Hypersim (CC BY-SA 3.0), Replica, Structured3D, SUN RGB-D, NYUv2, iBims-1, 2D-3D-S, ScanNet/ScanNet++ terms. Give image and annotation licences separately. A small in-house test protocol (number of rooms, what to measure, metrics: room-dimension error, object footprint and position error, recall) and the state-of-the-art numbers to compare against.

H. CPU deployment. ONNX Runtime, OpenVINO and torch.compile for a ViT-S DPT depth model and RF-DETR on Intel Xeon; int8 quantisation and its accuracy impact; thread settings; published latency numbers.

I. Correction UX with minimal input. How commercial apps ask users to fix scale and layout with the fewest actions (one length, a door, the ceiling height), and how they show confidence.

## Required PDF structure

1. One-page executive summary in Russian for the team; everything else in English.
2. Ranked action plan for the next 24–36 hours: the top 5–7 changes with expected effect on room-size error, object placement error and recall, effort in hours, risk, licence status, and how to measure the effect.
3. Model comparison tables: task, input, accuracy (benchmark + metric + value + source), licence of code, licence of weights, commercial use yes/no, CPU latency if reported, memory, Python integration notes, link.
4. Algorithms and formulas we can implement directly, with variable definitions and pitfalls: scale from camera height, door or ceiling height and known furniture; robust multi-cue scale fusion with uncertainty; FOV correction for metric depth; AR hit-test homography; scale-consistent multi-view registration.
5. Datasets table: name, content, size, image licence, annotation licence, commercial use, download size, usefulness for us.
6. Risks and pitfalls (licence traps, failure modes) with sources.
7. References with URLs and access dates.

Format: PDF of at most 30 pages, numbered sections, tables, clickable links, file name `MoveLogic_CV_Research.pdf`.
