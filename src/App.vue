<script setup>
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import MascotLoader from '@/components/business/MascotLoader.vue'
</script>

<template>
  <el-config-provider :locale="zhCn">
    <router-view />
    <MascotLoader />
  </el-config-provider>
</template>
