<script setup>
// The specification's contents: groups of pages, each page with its sections. The current page
// is open; every other page is a closed disclosure.
defineProps({
  tree: { type: Array, required: true },
  where: { type: String, required: true },
  groupLabel: { type: Function, required: true },
  navLabel: { type: String, required: true },
})
</script>

<template>
  <nav class="spec-nav" :aria-label="navLabel">
    <template v-for="(group, n) in tree" :key="group.name">
      <p :id="`spec-nav-${where}-${n}`" class="spec-nav-label">{{ groupLabel(group.name) }}</p>
      <ul class="spec-tree" :aria-labelledby="`spec-nav-${where}-${n}`">
        <li v-for="item in group.pages" :key="item.key" :class="{ 'spec-leaf': !item.branches.length }">
          <details v-if="item.branches.length" :open="item.current">
            <summary>
              <a :href="item.route" :aria-current="item.current ? 'page' : undefined"><span class="secno">{{ item.number }}</span> {{ item.label }}</a>
            </summary>
            <ul>
              <li v-for="branch in item.branches" :key="branch.id">
                <a :href="`${item.route}#${branch.id}`"><span v-if="branch.number" class="secno">{{ branch.number }}</span> {{ branch.title }}</a>
                <ul v-if="branch.children.length">
                  <li v-for="child in branch.children" :key="child.id">
                    <a :href="`${item.route}#${child.id}`"><span v-if="child.number" class="secno">{{ child.number }}</span> {{ child.title }}</a>
                  </li>
                </ul>
              </li>
            </ul>
          </details>
          <a v-else :href="item.route" :aria-current="item.current ? 'page' : undefined"><span class="secno">{{ item.number }}</span> {{ item.label }}</a>
        </li>
      </ul>
    </template>
  </nav>
</template>
