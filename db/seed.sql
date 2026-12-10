INSERT IGNORE INTO categories (name, slug, icon) VALUES
 ('Phones & Tablets','phones','📱'),('Electronics','electronics','🎧'),('Fashion','fashion','👕'),
 ('Home & Kitchen','home','🍳'),('Beauty','beauty','💄'),('Gaming','gaming','🎮'),
 ('Supermarket','supermarket','🛒'),('Sports','sports','⚽');


INSERT INTO products (merchant_id, merchant_name, category_id, title, description, price_cents, old_price_cents, stock, image_key) VALUES
 ('seed','Souqy Official',1,'Smartphone X12 128GB Dual SIM','6.5 inch display, 5000mAh battery, 50MP camera.',899900,1099900,40,'https://placehold.co/500x500/fef3e6/f68b1e?text=phone'),
 ('seed','Souqy Official',1,'Tablet Pro 10.4" 64GB','Wi-Fi tablet for study and streaming.',649900,749900,25,'https://placehold.co/500x500/fef3e6/f68b1e?text=tablet'),
 ('seed','TechHub',2,'Wireless Earbuds Bluetooth 5.3','Noise reduction, 24h battery with case.',129900,199900,120,'https://placehold.co/500x500/fef3e6/f68b1e?text=buds'),
 ('seed','TechHub',2,'Smart Watch Series 5','Heart rate, sleep tracking, waterproof.',159900,249900,60,'https://placehold.co/500x500/fef3e6/f68b1e?text=watch'),
 ('seed','TechHub',2,'Portable Bluetooth Speaker','Loud, 12h playtime, IPX6.',89900,129900,80,'https://placehold.co/500x500/fef3e6/f68b1e?text=speaker'),
 ('seed','Urban Wear',3,'Men Cotton Polo Shirt','Slim fit, 100% cotton.',34900,49900,200,'https://placehold.co/500x500/fef3e6/f68b1e?text=polo'),
 ('seed','Urban Wear',3,'Women Casual Sneakers','Light and comfortable for daily use.',79900,119900,90,'https://placehold.co/500x500/fef3e6/f68b1e?text=shoes'),
 ('seed','HomeLine',4,'Non-stick Cookware Set 10 pcs','Granite coating, induction compatible.',189900,259900,35,'https://placehold.co/500x500/fef3e6/f68b1e?text=pans'),
 ('seed','HomeLine',4,'Air Fryer 5L Digital','Cook with 90% less oil.',229900,319900,30,'https://placehold.co/500x500/fef3e6/f68b1e?text=fryer'),
 ('seed','Glow',5,'Vitamin C Face Serum 30ml','Brightening serum for daily care.',24900,39900,150,'https://placehold.co/500x500/fef3e6/f68b1e?text=serum'),
 ('seed','GameZone',6,'Wireless Gaming Controller','Compatible with PC and consoles.',109900,149900,45,'https://placehold.co/500x500/fef3e6/f68b1e?text=pad'),
 ('seed','FitLife',8,'Adjustable Dumbbell Set 20kg','Home gym set with case.',139900,189900,20,'https://placehold.co/500x500/fef3e6/f68b1e?text=dumb');
