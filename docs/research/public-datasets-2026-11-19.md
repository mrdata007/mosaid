# Public voice and photo sets we could use (searched 2026-11-19)

Purpose: test Darija listening and photo counting **before** Ali's own photos and recordings arrive.
We don't train a model; these sets are only for testing. Nothing is downloaded yet. Ali must say yes first.
Each licence below comes from the dataset's own page, and **must be re-read before download**.

## Darija voice

| Set | Size | Licence | Paid product OK? | Note |
|---|---|---|---|---|
| DVoice v1.1 Darija ([Zenodo](https://zenodo.org/records/5824476), [HF mirror](https://huggingface.co/datasets/BrunoHays/DVOICEv1.1-Darija/blob/main/README.md)) | ~1.2 GB | CC BY 4.0 (on the mirror) | Yes, with credit | **Best first pick.** Confirm the licence on Zenodo itself. |
| atlasia DODa audio ([HF](https://huggingface.co/datasets/atlasia/DODa-audio-dataset)) | 12,743 clips | MIT | Probably | Card also says "research and development"; gated (asks for contact info). |
| atlasia Darija Wiki audio ([HF](https://huggingface.co/datasets/atlasia/Moroccan-Darija-Wiki-Audio-Dataset)) | 551 clips | CC BY-SA 4.0 | Yes, with credit | Small. Share-alike only matters if we publish changed copies. |
| Common Voice (Mozilla) | Arabic: 158 h; Moroccan subset size not found | CC0 | Yes | Check if a Moroccan (ary) part exists and how big it is. |
| SpeechData.ai conversational ([HF card](https://huggingface.co/datasets/SpeechDataAI/moroccan-darija-conversational-speech)) | 1,500 h, 150 speakers | Paid commercial licence | Yes, if we buy | Real conversations recorded in Morocco, with speaker consent. Free samples on request. Costs money: Ali decides. |
| anassdabaghi tts_darija ([HF](https://huggingface.co/datasets/anassdabaghi/tts_darija)) | — | CC BY 4.0 on paper | **Avoid** | Cut from public videos; the uploader may not own the rights. |
| abnajlae darija-asr-corpus ([HF](https://huggingface.co/datasets/abnajlae/darija-asr-corpus)) | — | Mixed | **Avoid** | Includes YouTube parts with no clear rights. |

Limit: almost all are clean read-aloud speech. None sound like a worker in a noisy workshop saying an item name.

## Photos (workshop / hardware items)

| Set | Licence | Paid product OK? | Note |
|---|---|---|---|
| SortScrews ([paper](https://arxiv.org/html/2603.13027v1)) | CC BY 4.0 | Yes, with credit | 560 photos, 6 screw types. Small but clean. |
| Open Images V7 ([Google](https://research.google/blog/open-images-v7-now-featuring-point-labels/)) | Labels CC BY 4.0; images mostly CC BY 2.0 | Yes, per image, with credit | Huge. Pick only the tool / hardware classes; check each image's licence in its metadata. |
| Roboflow Universe screw sets (e.g. [this one](https://universe.roboflow.com/dataset-final/screws-lehkd/dataset/)) | Varies; some CC BY 4.0 | Only those marked CC BY | Check each page; many show no licence. |
| MVTec Screws ([page](https://www.mvtec.com/company/research/datasets/mvtec-screws)) | CC BY-NC-SA 4.0 | **No** | Non-commercial. |
| SKU-110K shop shelves ([Voxel51 card](https://docs.voxel51.com/dataset_zoo/datasets_hf/sku110k_test.html)) | Academic, non-commercial (Trax) | **No** | Roboflow copies claiming CC BY don't change this. |

Limit: no public set has aluminium profiles, panels, hinges or piles of workshop stock. Only real photos from
Ali's customers can prove the counting works on those.

## Plan if Ali says yes
1. Download DVoice v1.1 + SortScrews + a filtered slice of Open Images (tools/hardware), into `tools/gate-tests/` data folders (git-ignored).
2. Run them through the existing gate-test scripts and note the weak spots.
3. Ali's own set then shrinks to about 50 photos + one short recording session, used as the final check.
4. Optional: ask SpeechData.ai for free samples and a price (Ali's call, it costs money).
