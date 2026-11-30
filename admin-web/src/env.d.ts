/// <reference types="vite/client" />

declare module 'vue' {
  interface GlobalDirectives {
    vLoading: (typeof import('element-plus'))['vLoading']
  }
}

export {}
