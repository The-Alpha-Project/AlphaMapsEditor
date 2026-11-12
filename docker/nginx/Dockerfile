# Alpine's own nginx package instead of the official nginx image: the official
# image has no brotli module, and Alpine ships a matching nginx-mod-http-brotli.
FROM alpine:3.23

RUN apk add --no-cache nginx nginx-mod-http-brotli

COPY docker/nginx/nginx.conf /etc/nginx/nginx.conf

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
