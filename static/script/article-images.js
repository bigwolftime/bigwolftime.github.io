// Make standalone article images open in the existing Fancybox gallery.
if (window.Fancybox) {
  for (const image of document.querySelectorAll("article .entry p > img")) {
    const link = document.createElement("a");
    link.href = image.src;
    link.dataset.fancybox = "article";
    image.replaceWith(link);
    link.append(image);
  }
  window.Fancybox.bind('[data-fancybox="article"]');
}
