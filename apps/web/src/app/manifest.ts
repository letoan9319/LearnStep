import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/study",
    name: "LearnStep - Hiểu thêm mỗi ngày",
    short_name: "LearnStep",
    description: "Tự học Giải tích, Đại số tuyến tính và Vật lý với trợ giảng AI, thẻ ghi nhớ và nhóm học.",
    lang: "vi",
    start_url: "/study",
    scope: "/",
    display: "standalone",
    background_color: "#f7f9f5",
    theme_color: "#ffffff",
    categories: ["education"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
