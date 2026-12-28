import { inject } from "@angular/core";
import { MatIconRegistry } from "@angular/material/icon";
import { DomSanitizer } from "@angular/platform-browser";

import add from "../../icons/add.svg" with { loader: "text" };
import arrowBack from "../../icons/arrow_back.svg" with { loader: "text" };
import block from "../../icons/block.svg" with { loader: "text" };
import brightnessAuto from "../../icons/brightness_auto.svg" with { loader: "text" };
import checkCircle from "../../icons/check_circle.svg" with { loader: "text" };
import chevronLeft from "../../icons/chevron_left.svg" with { loader: "text" };
import chevronRight from "../../icons/chevron_right.svg" with { loader: "text" };
import close from "../../icons/close.svg" with { loader: "text" };
import cloudDone from "../../icons/cloud_done.svg" with { loader: "text" };
import cloudOff from "../../icons/cloud_off.svg" with { loader: "text" };
import darkMode from "../../icons/dark_mode.svg" with { loader: "text" };
import deleteIcon from "../../icons/delete.svg" with { loader: "text" };
import edit from "../../icons/edit.svg" with { loader: "text" };
import event from "../../icons/event.svg" with { loader: "text" };
import favorite from "../../icons/favorite.svg" with { loader: "text" };
import filterList from "../../icons/filter_list.svg" with { loader: "text" };
import github from "../../icons/github.svg" with { loader: "text" };
import group from "../../icons/group.svg" with { loader: "text" };
import help from "../../icons/help.svg" with { loader: "text" };
import info from "../../icons/info.svg" with { loader: "text" };
import key from "../../icons/key.svg" with { loader: "text" };
import lightMode from "../../icons/light_mode.svg" with { loader: "text" };
import coffee from "../../icons/local_cafe.svg" with { loader: "text" };
import logout from "../../icons/logout.svg" with { loader: "text" };
import menu from "../../icons/menu.svg" with { loader: "text" };
import moreVert from "../../icons/more_vert.svg" with { loader: "text" };
import openInNew from "../../icons/open_in_new.svg" with { loader: "text" };
import refresh from "../../icons/refresh.svg" with { loader: "text" };
import search from "../../icons/search.svg" with { loader: "text" };
import searchOff from "../../icons/search_off.svg" with { loader: "text" };
import settings from "../../icons/settings.svg" with { loader: "text" };
import trailer from "../../icons/smart_display.svg" with { loader: "text" };
import star from "../../icons/star.svg" with { loader: "text" };
import visibility from "../../icons/visibility.svg" with { loader: "text" };
import visibilityOff from "../../icons/visibility_off.svg" with { loader: "text" };
import warning from "../../icons/warning.svg" with { loader: "text" };

/** By the name to use in `<mat-icon svgIcon="…">`. */
const ICONS = {
  add,
  "arrow-back": arrowBack,
  block,
  "check-circle": checkCircle,
  "chevron-left": chevronLeft,
  "chevron-right": chevronRight,
  close,
  "cloud-done": cloudDone,
  "cloud-off": cloudOff,
  coffee,
  delete: deleteIcon,
  edit,
  event,
  favorite,
  filter: filterList,
  github,
  group,
  help,
  info,
  key,
  logout,
  menu,
  more: moreVert,
  "open-in-new": openInNew,
  refresh,
  search,
  "search-off": searchOff,
  settings,
  star,
  "theme-dark": darkMode,
  "theme-light": lightMode,
  "theme-system": brightnessAuto,
  trailer,
  visibility,
  "visibility-off": visibilityOff,
  warning,
};

/** The icons are part of the bundle, so nothing has to be loaded for them. */
export function registerIcons(): void {
  const registry = inject(MatIconRegistry);
  const sanitizer = inject(DomSanitizer);
  for (const [name, svg] of Object.entries(ICONS)) {
    registry.addSvgIconLiteral(name, sanitizer.bypassSecurityTrustHtml(svg));
  }
}
