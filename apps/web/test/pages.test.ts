import { expect, test } from "vitest";
import { renderLauncherHtml } from "../../server/src/launcherHtml";
import { addWebFeatures } from "../src/pages";

test("the web features still find everything they use in the stock launcher page", () => {
  const stock = renderLauncherHtml({
    appUrl: "https://example.com",
    assetsBaseUrl: "https://example.com/assets/",
    serverBaseUrl: "https://example.com/",
    userId: "1",
    oauthToken: "token",
    gameToken: "token",
    facebookAppId: "1",
    lang: "en",
    debugMode: false,
    climateMode: false,
    oldItemDesigns: false,
    localUserName: "Player",
    localCityName: "City",
    localProfilePictureUrl: ""
  });
  for (const id of ["wcrm_cbar", "tab-bar", "wcrm_footer", "footer", "page", "gameEmbed", "game_frame", "local_profile_settings"]) {
    expect(stock).toContain(`id="${id}"`);
  }
  expect(stock).toContain("function loadLocalResources()");

  const page = addWebFeatures(stock);
  expect(page).toContain('<script src="/ruffle/ruffle.js">');
  expect(page).toMatch(/<body[^>]*>\s*<details id="web_menu">/);
  expect(page).toContain('id="web_notice"');
});
