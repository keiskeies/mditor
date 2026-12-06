# MDitor 像素复核样张

v1.0.28 minimap 渲染复核。本文档混排了所有构造类型，便于肉眼确认缩略图里每一行都能读出来。

## 散文段落

这是一段中等长度的中文文字，用来观察 glyph 纹理：缩略图里它不应该是一根实心的色条，而是按字符列点亮的、词与词之间留有缝隙的短划线。

The quick brown fox jumps over the lazy dog, and a second sentence follows on the very same line to make the ragged right edge visible in the picture.

短行。

这一行故意写得非常长，以便填满整个四十一列的墨区右边界，验证列标记不会越过 MINIMAP_PAD_X 定义的右缘：aaaaaaaaaa bbbbbbbbbb cccccccccc dddddddddd eeeeeeeeee ffffffffff。

    缩进四格的段落，缩略图中应当整体向右偏移一个 indent 单元格。

## 列表

- 无序列表第一项
- 无序列表第二项，比第一项长一些
  - 嵌套的第三级列表项
- [ ] 未完成任务
- [x] 已完成任务

1. 有序列表第一
2. 有序列表第二项稍长
3. 有序列表第三项

## 引用

> 被引用的段落，左边有 2px 边界条。
> 引用的第二行。

## 代码

```js
function renderMinimap(ctx, model) {
  for (const row of model.rows) {
    if (row.kind === "blank") continue;
    paintRow(ctx, row);
  }
}
```

## 表格

| 构造 | 墨色 | 形态 |
| --- | --- | --- |
| 标题 | 加粗横线 | 按 level 缩进 |
| 代码 | 代码色 | 左侧槽轨 |
| 表格 | 表格色 | 网格发丝线 |

## 公式

$$
E = mc^2
$$

---

## 结尾段落

最后一段普通文字。它和前面的所有段落一起，构成缩略图里「可阅读」的纹理主体。
