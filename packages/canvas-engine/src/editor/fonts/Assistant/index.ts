// UI font of the editor chrome. Not registered as a canvas font family; only used when
// DOM-rendered text (e.g. page names) has to be reproduced outside the editor.
import Regular from "./Assistant-Regular.woff2";

import { type EasyDrawFontFaceDescriptor } from "../Fonts";

export const AssistantFontFaces: EasyDrawFontFaceDescriptor[] = [
  { uri: Regular, descriptors: { weight: "400" } },
];
