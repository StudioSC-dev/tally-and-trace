// Imported first by main.tsx, so nothing else in the app runs in a browser without the CSS it needs. index.html makes
// the check and holds the message; throwing here is what stops the rest of the app from loading.
if (document.documentElement.hasAttribute('data-old-browser')) {
  throw new Error('This browser is too old for the app: index.html shows the message.')
}

document.getElementById('old-browser')?.remove()

export {}
