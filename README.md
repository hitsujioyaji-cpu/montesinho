# Aldeia de Montesinho: village walk-through

A walk-through, at real scale, of the Aldeia de Montesinho (Parque Natural de Montesinho, Bragança, Portugal),
made as a prototype for documenting and preserving old villages that are being abandoned.

Open it in Chrome or Edge and choose **Install** (the icon at the right of the address bar, or ⋯ ▸ Apps ▸
Install this site as an app). It then opens from the Start menu in its own window, and works offline after
the first visit.

## What is measured and what is estimated

- **Measured:**
  - Terrain, building heights, roof ridges and tree positions and heights: 50 cm LiDAR from the Direção-Geral do Território (2024).
  - Building outlines and lanes: OpenStreetMap.
  - Ground colour: the DGT orthophoto (OrtoSat 2023).
- **Hand-modelled landmarks:** the church, the cemetery, the cross and fountain, the café, and six groups of houses,
  among them the east lane around house 16.
  - Their sizes come from the LiDAR.
  - Details visible in Wikimedia Commons photos follow those photos.
  - Details no photo shows follow the village's style and are marked as estimated in the project notes.
- **Church stone, from open photographs:** the side chapel and chancel wall show the church's own stones, placed to
  scale from a photo. Parts the photo does not show (behind the yard wall) are filled with stones of the same wall.
  The other church walls use matching stone from the same photo. The fine granite grain comes from a close-up of
  another Montesinho building. Relief (normal maps) is estimated from the colour.
- **Generated:** the other houses, from their outlines and heights, in the local style.
  - Roofs are slate, except 17 that the DGT aerial photo (or a village photo) shows in clay tile. The match is by colour
    and by eye; old clay can look grey-brown from the air, so some clay roofs may still be shown as slate.
- **AI-generated, not captured:** the wall materials of the generated houses (granite rubble, coursed schist,
  granite blocks, lime render, dressed granite). They are stand-ins until photos from the site visit replace them.
  - The textures were made with Qwen Image 2.1 text-to-image, from descriptions of a real Montesinho street photo.
  - Their PBR maps (normal, roughness, ambient occlusion) were estimated with Comfy Tatami (Apache-2.0).
  - Their colours were graded to the walls in a Montesinho photo.

## Credits and licences

- Direção-Geral do Território: LiDAR (MDT, MDS) and OrtoSat 2023, CC BY 4.0.
- © OpenStreetMap contributors, ODbL.
- Reference photos: Wikimedia Commons contributors (CC BY / CC BY-SA). They are used as references only, except for the textures named here and in the next line. These are straightened, retouched and colour-graded from photos by Pedro from Maia (Porto), CC BY 2.0: the church stone (`church_south`, `church_rubble2`, `church_granite2`) from "The lost village of Montesinho XXI", https://commons.wikimedia.org/wiki/File:The_lost_village_of_Montesinho_XXI_(50806560636).jpg, and "The lost village of Montesinho XI", https://commons.wikimedia.org/wiki/File:The_lost_village_of_Montesinho_XI_(50802375798).jpg; and the façade textures of house no. 2 (`casa2_*`) are straightened, retouched and colour-graded from "The lost village of Montesinho XIX" by Pedro from Maia (Porto), CC BY 2.0, https://commons.wikimedia.org/wiki/File:The_lost_village_of_Montesinho_XIX_(50804407443).jpg
- Granite of the cross and fountain (`fonte_granite_*`, `fonte_cross_*`) and roof slates of the house behind them (`fonte_slate_*`): straightened, retouched and colour-graded from "Montezinho - Portugal (14519689701)" by Vitor Oliveira, CC BY-SA 2.0, https://commons.wikimedia.org/wiki/File:Montezinho_-_Portugal_(14519689701).jpg. These texture files are therefore CC BY-SA 2.0 too.
- Rubble walls of the hand-modelled houses and the café (`mt_rubble_photo_*`, `row_rubble_diff`, `leste_rubble_diff`): cropped, evened out and colour-graded from "30984 Montesinho outskirts near dusk" by Panegyrics of Granovetter (Toronto), CC BY-SA 4.0, https://commons.wikimedia.org/wiki/File:30984_Montesinho_outskirts_near_dusk_(54961523814).jpg. These texture files are therefore CC BY-SA 4.0 too.
- Textures: Poly Haven (CC0), plus slate and stone made for this project.
- Wall materials of the generated houses: AI-generated with Qwen Image 2.1, PBR maps by Comfy Tatami (Apache-2.0). Not captured data.
- three.js (MIT), loaded from jsDelivr.
