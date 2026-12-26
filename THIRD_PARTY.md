# Third-party material

| Item | Use | License | Source |
|---|---|---|---|
| Atkinson Hyperlegible Next (variable) | UI font | SIL OFL 1.1 | https://github.com/googlefonts/atkinson-hyperlegible-next via `@fontsource-variable/atkinson-hyperlegible-next` |
| Atkinson Hyperlegible Mono (variable) | Monospace font | SIL OFL 1.1 | https://github.com/googlefonts/atkinson-hyperlegible-next-mono via `@fontsource-variable/atkinson-hyperlegible-mono` |
| Preact | UI library | MIT | https://preactjs.com |
| openScope EHAM airport data | Runway thresholds, fixes, TMA polygon in `data/airports/EHAM.json` | MIT | https://github.com/openscope/openscope |
| openScope EGLL airport data | Runway thresholds, fixes and the London TMA boundary in `data/airports/EGLL.json`, built by `scripts/build-egll.py` | MIT | https://github.com/openscope/openscope |
| OurAirports | Runway length and width | Public domain | https://ourairports.com/data/ |
| ONNX Runtime Web | Runs the TTS and ASR models (self-hosted WASM) | MIT | https://github.com/microsoft/onnxruntime |
| Transformers.js | Whisper pipeline | Apache-2.0 | https://github.com/huggingface/transformers.js |
| piper-wasm (espeak-ng + piper-phonemize build) | Phonemizer for Piper TTS (self-hosted WASM + data) | MIT build scripts; espeak-ng is GPL-3.0, see note | https://github.com/diffusion-studio/piper-wasm |
| Piper voice `en_GB-vctk-medium` | Pilot voices (downloaded at runtime from Hugging Face) | Model MIT (Piper); trained on VCTK, CC BY 4.0 | https://huggingface.co/rhasspy/piper-voices · https://datashare.ed.ac.uk/handle/10283/3443 |
| Whisper base.en / tiny.en (ONNX, Xenova) | Speech recognition (downloaded at runtime) | Apache-2.0 (weights MIT, OpenAI) | https://huggingface.co/Xenova/whisper-base.en · https://huggingface.co/Xenova/whisper-tiny.en |
| OpenStreetMap | Airport layout of the tower view (runway areas, taxiways, aprons, holding positions, grass) in `public/tower/ground.json`, built by `scripts/build-tower-ground.py`; land use, water and motorways in `public/tower/land.json`, built by `scripts/build-tower-land.py`; airport buildings in `public/tower/buildings.json`, built by `scripts/build-tower-buildings.py`; stand lines, gates, jet bridges and floodlight masts in `public/tower/stands.json`, built by `scripts/build-tower-stands.py`. Credited on screen: "Airport layout © OpenStreetMap contributors". The file is a derived database and is itself available under the ODbL | ODbL 1.0 | https://www.openstreetmap.org/copyright |
| Poly Haven | Pavement textures of the tower view: `aerial_asphalt_01` and `concrete_floor_worn_001`, made grey, slabbed and resized by `scripts/build-tower-textures.py` into `public/tower/tex/` | CC0 1.0 | https://polyhaven.com/license |
| three.js 0.170.0 | 3D tower view (loaded only in tower mode) | MIT | https://github.com/mrdoob/three.js |

**Note on espeak-ng:** the phonemizer WASM includes espeak-ng, which is GPL-3.0. It is served as a separate runtime file (`vendor/piper_phonemize.wasm` and `.data`), part of this GPL-3.0 game like the rest. Corresponding source: espeak-ng and piper-phonemize as built by `@diffusionstudio/piper-wasm` 1.0.0, https://github.com/diffusion-studio/piper-wasm. The GPL-3.0 text (`vendor/GPL-3.0.txt`) and a notice with the source links (`vendor/piper_phonemize.NOTICE.txt`) are served next to it; both come from `licenses/` and are copied by `scripts/copy-wasm.mjs`. Accepted by the project owner on 2026-11-17 (see DECISIONS.md); if this arrangement is ever questioned, the fallback is to relicense the project as GPL-3.0.
