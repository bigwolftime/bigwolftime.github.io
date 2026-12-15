# LOFFER 博客

本站使用 Hugo 生成静态网页，沿用 FromEndWorld 的 LOFFER 样式。GitHub Actions 构建后自动发布到 GitHub Pages。

## 本地预览

安装 Hugo 和 Dart Sass，确保 `hugo` 和 `sass` 在命令行可用。部署使用的版本见 [Pages 工作流](.github/workflows/pages.yml)。

```sh
hugo server --buildDrafts
```

## 写文章

```sh
hugo new content posts/my-post.md
```

文章保存在 `content/posts/`。首页摘要可用 `<!--more-->` 与正文分隔。准备发布时，移除文章的 `draft: true`，将提交推送到 `master`。

giscus 按文章路径匹配 GitHub Discussions。已发布文章的 `url` 需保留原有大小写和末尾斜杠。站点菜单和评论仓库配置位于 `hugo.yaml`。

## 致谢

- [原始 LOFFER 主题](https://github.com/FromEndWorld/LOFFER)
- [Hugo](https://gohugo.io/)
