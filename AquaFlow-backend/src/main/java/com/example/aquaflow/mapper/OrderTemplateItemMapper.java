package com.example.aquaflow.mapper;

import com.example.aquaflow.entity.OrderTemplateItem;
import org.apache.ibatis.annotations.*;

import java.util.List;

@Mapper
public interface OrderTemplateItemMapper {

    @Insert("insert into order_template_item(template_id, product_id, quantity) " +
            "values(#{templateId}, #{productId}, #{quantity})")
    @Options(useGeneratedKeys = true, keyProperty = "id")
    void insert(OrderTemplateItem item);

    @Select("select i.*, coalesce(v.station_product_name,p.name) as product_name, p.category, coalesce(v.station_product_spec,p.spec) as spec from order_template_item i " +
            "join order_template t on t.id=i.template_id " +
            "left join product p on p.id=i.product_id and (p.owner_station_id is null or p.owner_station_id=t.station_id) " +
            "left join inventory v on v.product_id=p.id and v.station_id=t.station_id " +
            "where i.template_id=#{templateId} order by i.id")
    List<OrderTemplateItem> listByTemplateId(@Param("templateId") Long templateId);

    @Delete("delete from order_template_item where template_id = #{templateId}")
    void deleteByTemplateId(@Param("templateId") Long templateId);
}
