"use client";

import type { MouseEvent } from "react";

function returnToGallery(event: MouseEvent<HTMLAnchorElement>) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
    return;

  const [referringPage] = document.referrer.split(/[?#]/, 1);
  if (referringPage === event.currentTarget.href && history.length > 1) {
    event.preventDefault();
    history.back();
  }
}

export function BackLink() {
  return (
    <a href="/" onClick={returnToGallery}>
      Zpět
    </a>
  );
}
