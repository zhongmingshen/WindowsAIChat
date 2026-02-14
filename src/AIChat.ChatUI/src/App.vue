<template>
  <div class="app-container">
    <ChatView />
  </div>
</template>

<script setup lang="ts">
import ChatView from './components/ChatView.vue'
</script>

<style scoped>
.app-container {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--surface-primary);
}
</style>
