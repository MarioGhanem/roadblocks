// Settings for the Lebanon roadblocks site. Everything works as delivered, with no key and no account.
window.ROADBLOCKS_CONFIG = {
  // Where the site reads the blockages from. Leave as is when the site and the data live in the same place.
  dataUrl: "data/roadblocks.json",
  // How often an open page checks for new data, in seconds.
  refreshSeconds: 60,

  // Free map: OpenStreetMap. If the site becomes very busy, put another tile provider's address here.
  tileUrl: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  tileAttribution: "&copy; <a href=\"https://www.openstreetmap.org/copyright\" target=\"_blank\" rel=\"noopener\">OpenStreetMap</a>",
  // Free route search: the public Valhalla server run by FOSSGIS.
  routingUrl: "https://valhalla1.openstreetmap.de",

  // Optional. Leave empty to stay on the free map. With a Google Maps key the site switches to Google Maps
  // and Google routes (needs a Google billing account; see README).
  googleMapsKey: ""
};
