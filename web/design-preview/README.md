# Mosaid ERP screen gallery

Open `index.html` in a browser. Select an app, then a module. Use the language and theme controls to review the French and Arabic layouts in light or dark. Each module has its own shareable fragment, for example `#paie/overview`.

The gallery includes 18 live apps and 22 catalogue-only products. The 125 design mockups use illustrative business records. They work offline. Live-screen links in this edition open the customer ERP and require the usual account permissions. The local reports edition displays 139 French desktop screenshots in place of these links.

To rebuild the standalone HTML from `web/` with the existing web dependencies installed, run:

```sh
node design-preview/build.mjs design-preview
```

Pass another output directory to build the reports edition. Place the reviewed live captures at `live/<app-id>/<action-id>.png` under that directory first. The generator reads the app registry, menu visibility, translations, brand assets and customer CSS tokens. Demo records and layouts live in `products.mjs` and `modules.mjs`. The customer app does not import the gallery.

On the reports home screen, **Télécharger la galerie** saves a single HTML file containing all reviewed screenshots and mockups. Open it in a browser to review it offline. The reports build checks that every live screenshot is present.
