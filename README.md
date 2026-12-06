# Grok Việt Mô Tả

Công cụ web tĩnh cho chủ shop online (Shopee, TikTok Shop, Facebook). Bạn nhập thông tin sản phẩm, Grok viết giúp **mô tả kiểu Shopee**, **bài đăng bán hàng** và **5 tiêu đề**. Toàn bộ giao diện bằng tiếng Việt. Không cần cài đặt, không có bước build.

Trang: [https://skyman8899.github.io/grok-viet-mo-ta/](https://skyman8899.github.io/grok-viet-mo-ta/)

![Giao diện trên máy tính: form sản phẩm, mô tả, bài đăng và 5 tiêu đề](docs/screenshot.png)

![Giao diện trên điện thoại](docs/screenshot-mobile.png)

## Công cụ làm gì

Sau khi bạn bấm **Tạo nội dung**, trang nhận ba phần, mỗi phần có nút **Sao chép**:

1. Mô tả sản phẩm kiểu Shopee, có gạch đầu dòng
2. Bài đăng ngắn cho Facebook hoặc TikTok (emoji và hashtag), nghiêng theo nền tảng bạn chọn
3. Năm tiêu đề. Bấm **Chép** trên từng dòng, hoặc sao chép cả năm

Nút **Dùng thử với dữ liệu mẫu** điền sẵn một sản phẩm để xem cách điền. Mười lần tạo gần nhất được lưu trên máy để mở lại.

## Lấy API key xAI

1. Mở [console.x.ai](https://console.x.ai) và đăng nhập
2. Tạo một API key
3. Dán vào ô **API key xAI của bạn** trên trang

Model mặc định là `grok-4.7` (model chữ hiện tại trên tài liệu xAI, đối chiếu ngày 6/12/2026). Đổi được trong ô **Model**. Danh sách model: [docs.x.ai/developers/models](https://docs.x.ai/developers/models).

Phí mỗi lần tạo tính vào tài khoản xAI của bạn. Trang gửi `reasoning_effort: low` để bài bán hàng trả về nhanh hơn mức suy luận mặc định.

## Cách dùng

1. Mở trang và dán API key
2. Điền tên sản phẩm, ngành hàng, đặc điểm nổi bật, giá và đối tượng khách
3. Chọn giọng văn: thân thiện, chuyên nghiệp hoặc hài hước
4. Chọn nền tảng: Shopee, TikTok Shop hoặc Facebook
5. Bấm **Tạo nội dung**, đợi chữ hiện dần, rồi sao chép lên shop

Mô tả luôn theo kiểu Shopee. Bài đăng và tiêu đề theo nền tảng đã chọn. Công cụ không bịa thông số, chứng nhận hay số lượt bán — hãy ghi đúng đặc điểm bạn muốn giữ.

Muốn xem giao diện trên máy: mở `index.html`, hoặc chạy một server tĩnh rồi vào trình duyệt.

```bash
python3 -m http.server
```

Gọi API từ `http://127.0.0.1` được, vì `api.x.ai` cho phép trình duyệt gọi chéo nguồn.

## Quyền riêng tư

- API key chỉ nằm trong `localStorage` của trình duyệt này
- Key chỉ được gửi tới `https://api.x.ai` khi bạn bấm **Tạo nội dung**
- Công cụ không có máy chủ riêng, không nhận key, không có trình phân tích
- Lịch sử 10 lần gần nhất cũng chỉ nằm trên máy bạn. **Xóa lịch sử** hoặc xóa dữ liệu trang là hết
- Font Be Vietnam Pro được nhúng trong thư mục `fonts/` (giấy phép SIL OFL, xem `fonts/OFL.txt`). Trang không gọi Google Fonts

## CORS

Đã kiểm tra ngày 6/12/2026. `https://api.x.ai/v1/chat/completions` **cho phép trình duyệt gọi trực tiếp**, nên trang không dùng proxy và không có ô Proxy URL.

- Preflight `OPTIONS` với `Origin: https://skyman8899.github.io`, method `POST`, header `authorization,content-type` trả `200` và `access-control-allow-origin: *`, `access-control-allow-methods: *`, `access-control-allow-headers: *`
- `POST` thật (kể cả khi key sai) cũng trả `access-control-allow-origin: *`
- Chrome đọc được thân phản hồi. Thử với key giả, trang hiện lỗi `Incorrect API key` từ api.x.ai, không bị chặn CORS

Nếu sau này xAI tắt CORS, trình duyệt sẽ báo không nhận được phản hồi. Khi đó cần một proxy do bạn giữ (ví dụ Cloudflare Worker) và trang sẽ phải trỏ sang proxy đó. Hiện tại không cần.

## GitHub Pages

Workflow [`.github/workflows/pages.yml`](.github/workflows/pages.yml) đăng bản tĩnh mỗi khi có commit trên nhánh `main`. Không build: workflow chỉ gom `index.html`, `styles.css`, `app.js`, `favicon.svg` và font.

Một lần trên GitHub, nếu trang chưa lên:

**Settings → Pages → Build and deployment → Source: GitHub Actions**

Sau khi workflow chạy xong, trang ở [https://skyman8899.github.io/grok-viet-mo-ta/](https://skyman8899.github.io/grok-viet-mo-ta/).

## Cách hoạt động

Trang gọi `POST https://api.x.ai/v1/chat/completions` (dạng tương thích OpenAI), `stream: true`, model mặc định `grok-4.7`. Nếu phản hồi là JSON thường thay vì luồng SSE, trang vẫn đọc được. Tài liệu xAI hiện khuyên Responses API cho tích hợp mới; công cụ này giữ chat completions vì đúng endpoint phổ biến và gọi được thẳng từ trình duyệt.

## English

A static page for Vietnamese online sellers. Enter a product, and Grok writes a Shopee-style description, a short Facebook/TikTok sales post, and five titles. You bring your own xAI API key. It stays in `localStorage` and is sent only to `https://api.x.ai`.

On 6 Dec 2026, `api.x.ai` allowed browser CORS (`Access-Control-Allow-Origin: *`, including `Authorization`), confirmed in Chrome, so there is no proxy. Default model: `grok-4.7`. Deployed with GitHub Actions to [https://skyman8899.github.io/grok-viet-mo-ta/](https://skyman8899.github.io/grok-viet-mo-ta/). Enable Pages once under Settings → Pages → Source: GitHub Actions.

This tool was built with the help of Grok's assistant.

## Giấy phép

MIT. Xem [LICENSE](LICENSE). Font trong `fonts/` theo SIL Open Font License.

Công cụ này được xây dựng với sự hỗ trợ của trợ lý Grok.
