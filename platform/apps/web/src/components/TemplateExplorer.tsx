"use client";

import { useMemo, useState } from "react";
import { Search, SlidersHorizontal } from "lucide-react";
import type { PublicTemplate } from "@getlayers/shared";
import { TemplateCard } from "./TemplateCard";

export function TemplateExplorer({
  templates,
  initialSearch = "",
  initialCategory = "All",
}: {
  templates: PublicTemplate[];
  initialSearch?: string;
  initialCategory?: string;
}) {
  const [search, setSearch] = useState(initialSearch);
  const [category, setCategory] = useState(initialCategory || "All");
  const [sort, setSort] = useState<"featured" | "newest" | "az">("featured");

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const template of templates) set.add(template.category);
    return ["All", ...Array.from(set).sort()];
  }, [templates]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    let rows = templates.filter((template) => {
      if (category !== "All" && template.category !== category) return false;
      if (!q) return true;
      return [template.title, template.description, template.category, template.framework, ...(template.tags ?? [])].join(" ").toLowerCase().includes(q);
    });
    if (sort === "az") rows = [...rows].sort((a, b) => a.title.localeCompare(b.title));
    else if (sort === "newest") rows = [...rows].sort((a, b) => (b.published_at ?? "").localeCompare(a.published_at ?? ""));
    else rows = [...rows].sort((a, b) => Number(a.tier === "free") - Number(b.tier === "free"));
    return rows;
  }, [templates, search, category, sort]);

  return (
    <div>
      <div className="filter-bar">
        <div className="filter-search">
          <Search size={16} aria-hidden="true" />
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search templates by name, mood or stack" aria-label="Search templates" />
        </div>
        <select className="select" style={{ width: "auto", height: 44, borderRadius: 999, paddingLeft: 16 }} value={sort} onChange={(event) => setSort(event.target.value as typeof sort)} aria-label="Sort templates">
          <option value="featured">Featured first</option>
          <option value="newest">Newest</option>
          <option value="az">A → Z</option>
        </select>
      </div>
      <div className="chip-row" style={{ marginBottom: 24 }}>
        {categories.map((item) => (
          <button type="button" key={item} className={`chip ${category === item ? "active" : ""}`} onClick={() => setCategory(item)}>
            {item}
          </button>
        ))}
        <span className="muted" style={{ fontSize: 12.5, marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 6 }}>
          <SlidersHorizontal size={13} />
          {filtered.length} of {templates.length} templates
        </span>
      </div>
      {filtered.length === 0 ? (
        <div className="empty-state">
          <h3>No templates match that search.</h3>
          <p>Try a colour, a mood like “dark” or “editorial”, or clear the filters to browse the whole library.</p>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setSearch("");
              setCategory("All");
            }}
          >
            Clear filters
          </button>
        </div>
      ) : (
        <div className="template-grid">
          {filtered.map((template, index) => (
            <TemplateCard key={template.id} template={template} priority={index < 3} />
          ))}
        </div>
      )}
    </div>
  );
}
