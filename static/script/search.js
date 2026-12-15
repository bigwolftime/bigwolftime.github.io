const searchInput = document.querySelector("#search-input");
const searchResults = document.querySelector("#search-results");
let searchIndex;

// Load the article index when the search field is first used.
searchInput.addEventListener("input", async () => {
  searchResults.replaceChildren();
  if (!searchInput.value.trim()) return;

  try {
    searchIndex ??= fetch(searchInput.dataset.index).then((response) => {
      if (!response.ok) throw new Error("Search index unavailable");
      return response.json();
    });
    const posts = await searchIndex;
    const query = searchInput.value.trim().toLowerCase();
    if (!query) return;

    const matches = posts.filter((post) =>
      [post.title, post.tags].join(" ").toLowerCase().includes(query)
    );
    searchResults.replaceChildren(...matches.slice(0, 10).map((post) => {
      const item = document.createElement("li");
      const link = document.createElement("a");
      link.href = post.url;
      link.textContent = post.title;
      item.append(link);
      return item;
    }));
    if (!matches.length) searchResults.textContent = "未找到相关文章";
  } catch {
    searchIndex = undefined;
    if (searchInput.value.trim()) searchResults.textContent = "暂时无法搜索，请重试";
  }
});
