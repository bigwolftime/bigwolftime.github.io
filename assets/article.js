const articleToc = document.querySelector(".article-toc-details");

if (articleToc) {
  const wideArticle = window.matchMedia("(min-width: 75rem)");

  // Keep the directory open on desktop and start it folded on a narrow screen.
  function setTocLayout() {
    articleToc.open = wideArticle.matches;
  }

  setTocLayout();
  wideArticle.addEventListener("change", setTocLayout);
  articleToc.addEventListener("click", (event) => {
    if (!wideArticle.matches && event.target.closest("a")) articleToc.open = false;
  });
}

const comments = document.querySelector(".giscus");

if (comments) {
  const giscusOrigin = "https://giscus.app";
  const theme = () => document.documentElement.dataset.theme || "light";
  const client = document.createElement("script");

  // Reuse the article's theme at mount time and whenever the device time changes modes.
  function updateCommentTheme() {
    comments.querySelector(".giscus-frame")?.contentWindow?.postMessage(
      { giscus: { setConfig: { theme: theme() } } },
      giscusOrigin
    );
  }

  document.addEventListener("themechange", updateCommentTheme);
  comments.addEventListener("load", (event) => {
    if (event.target.matches(".giscus-frame")) updateCommentTheme();
  }, true);

  Object.assign(client.dataset, comments.dataset, { theme: theme() });
  client.src = `${giscusOrigin}/client.js`;
  client.crossOrigin = "anonymous";
  client.async = true;
  comments.after(client);
}
