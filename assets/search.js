const search = document.querySelector(".site-search");
const searchInput = search.querySelector("#search-input");
const searchClear = search.querySelector(".search-clear");
const searchPanel = search.querySelector(".search-panel");
const searchStatus = search.querySelector(".search-status");
const searchResults = search.querySelector("#search-results");
const resultLimit = 10;

// Share the first index request and ignore responses for superseded queries.
let searchIndex;
let latestSearch = 0;

function loadSearchIndex() {
  searchIndex ??= fetch(searchInput.dataset.index)
    .then((response) => {
      if (!response.ok) throw new Error("Search index unavailable");
      return response.json();
    })
    .then((posts) => posts.map((post) => ({
      ...post,
      searchableText: [post.title, post.tags].join(" ").toLowerCase(),
    })))
    .catch((error) => {
      searchIndex = undefined;
      throw error;
    });

  return searchIndex;
}

// Use text nodes so titles from the index are displayed as written.
function createSearchResult(post) {
  const item = document.createElement("li");
  const link = document.createElement("a");
  const date = document.createElement("time");
  link.href = post.url;
  link.textContent = post.title;
  date.dateTime = post.date;
  date.textContent = post.date;
  link.append(date);
  item.append(link);
  return item;
}

// Match every keyword against the article title and tags as the input changes.
async function updateSearch() {
  const request = ++latestSearch;
  const query = searchInput.value.trim().toLowerCase();
  searchClear.hidden = !searchInput.value;
  searchPanel.hidden = !query;
  searchResults.replaceChildren();
  if (!query) {
    searchStatus.textContent = "";
    return;
  }

  searchStatus.textContent = "正在搜索…";
  try {
    const posts = await loadSearchIndex();
    if (request !== latestSearch) return;

    const keywords = query.split(/\s+/);
    const matches = posts.filter((post) =>
      keywords.every((keyword) => post.searchableText.includes(keyword))
    );
    searchResults.replaceChildren(...matches.slice(0, resultLimit).map(createSearchResult));
    searchStatus.textContent = matches.length
      ? `找到 ${matches.length} 篇文章${matches.length > resultLimit ? `，显示前 ${resultLimit} 篇` : ""}`
      : "未找到相关文章";
  } catch {
    if (request === latestSearch) searchStatus.textContent = "暂时无法搜索，修改关键词可重试";
  }
}

// Clearing restores focus so the next query can be entered immediately.
function clearSearch() {
  searchInput.value = "";
  searchInput.focus();
  updateSearch();
}

searchInput.addEventListener("input", (event) => {
  if (!event.isComposing) updateSearch();
});
searchInput.addEventListener("compositionend", updateSearch);
searchInput.addEventListener("focus", reopenSearch);
searchInput.addEventListener("click", reopenSearch);
searchClear.addEventListener("click", clearSearch);
search.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !event.isComposing && searchInput.value) {
    event.preventDefault();
    clearSearch();
  }
});

// Dismiss results while keeping the query available when the reader returns.
document.addEventListener("click", (event) => {
  if (!search.contains(event.target)) searchPanel.hidden = true;
});

function reopenSearch() {
  if (searchPanel.hidden && searchInput.value.trim()) updateSearch();
}

window.addEventListener("pageshow", updateSearch);
